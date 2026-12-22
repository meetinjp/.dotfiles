import assert from "node:assert/strict";
import { execFileSync, spawnSync } from "node:child_process";
import { existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, renameSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test as nodeTest } from "node:test";
import { fileURLToPath, pathToFileURL } from "node:url";

const root = fileURLToPath(new URL("../", import.meta.url));
const source = readFileSync(join(root, "herdr/.config/herdr-app/mods/new-task/main.js"), "utf8");

function temporary(t) {
	const dir = mkdtempSync(join(tmpdir(), "herdr test "));
	t.after(() => rmSync(dir, { recursive: true, force: true }));
	return dir;
}

for (const mod of ["new-task", "finish-task", "monitor"]) {
	const project = mod === "new-task" ? "scripts/herdr" : "scripts/herdr/" + mod;
	nodeTest(mod + " distributed JavaScript matches its TypeScript source without a Herdr installation", t => {
		const out = temporary(t);
		const result = spawnSync("tsc", ["--project", project, "--noCheck", "--outDir", out],
			{ cwd: root, encoding: "utf8" });
		if (result.error?.code === "ENOENT" && !process.env.CI) return t.skip("TypeScript unavailable");
		assert.equal(result.status, 0, result.stdout || result.stderr || String(result.error));
		const distributed = readFileSync(join(root, "herdr/.config/herdr-app/mods", mod, "main.js"), "utf8");
		assert.equal(readFileSync(join(out, "main.js"), "utf8"), distributed, "Run ./scripts/herdr/build.sh");
	});
}

// Runtime fixtures exercise Linux desktop commands, including GNU realpath -m.
const test = process.platform === "linux" ? nodeTest : nodeTest.skip;

// Load the distributed module with only its three native imports replaced.
// Each fixture gets real Git repositories, a private home and no real agents.
async function fixture(t) {
	const home = temporary(t);
	const env = { ...process.env, HOME: home, GIT_CONFIG_NOSYSTEM: "1", GIT_CONFIG_GLOBAL: "/dev/null" };
	for (const key of ["GIT_DIR", "GIT_INDEX_FILE", "GIT_WORK_TREE", "GIT_COMMON_DIR"]) delete env[key];
	const git = (cwd, ...args) => execFileSync("git", ["-c", "user.name=Test", "-c", "user.email=test@example.invalid", ...args],
		{ cwd, env, encoding: "utf8" }).trim();
	function repo(name) {
		const dir = join(home, name);
		mkdirSync(dir, { recursive: true });
		git(dir, "init", "-q", "-b", "main");
		git(dir, "commit", "-qm", "base", "--allow-empty");
		return dir;
	}
	const agents = [
		{ key: "claude", installed: true, name: "Claude Code", run: ["claude"] },
		{ key: "codex", installed: true, name: "Codex", run: ["codex", "--no-daemon"] },
	];
	const state = { home, git, repo, agents, spaces: [], panes: [], terminals: [], commands: [], notifications: [], settings: null, closed: false };
	function addTab(space, key, name, cwd = space.folder) {
		const tab = space.id + "-tab-" + space.tabs.length;
		space.tabs.push({ id: tab, name, named: !!name, index: space.tabs.length + 1 });
		state.panes.push({ tab, cwd, pane: "pane-" + tab, terminal: "terminal-" + tab, program: { key, shell: key === "zsh" } });
	}
	const host = {
		home: () => home, appHome: () => home,
		shared: key => state.preferences?.[key],
		readTextFile: async path => {
			if (path === "/proc/4321/stat") return state.shellStat ?? "4321 (bash) S 100 4321 100 34815 4321 0";
			if (path === "/proc/1234/stat") {
				if (state.processStat !== undefined) return state.processStat;
				return "1234 (agent) S 200 1234 200 34816 1234 0";
			}
			assert.equal(path, join(home, "settings.json"));
			return state.settings;
		},
		exec: async (command, args, { cwd, timeout }) => {
			assert.ok(cwd === home || cwd.startsWith(home + "/"));
			if (command === "readlink") {
				if (args.at(-1) === "/proc/5678/cwd") {
					state.parkedReads = (state.parkedReads ?? 0) + 1;
					return state.parkedFolder ? { code: 0, stdout: state.parkedFolder + "\n" } : { code: 1, stdout: "" };
				}
				const shell = args.at(-1) === "/proc/4321/cwd";
				assert.deepEqual(args, ["-e", "--", shell ? "/proc/4321/cwd" : "/proc/1234/cwd"]);
				const path = shell ? state.liveFolder : state.agentFolder ?? state.commands.findLast(c => c.argv)?.folder;
				return path ? { code: 0, stdout: path + "\n" } : { code: 1, stdout: "" };
			}
			assert.ok(["git", "realpath", "test", "mkdir", "find", "rmdir", "stat"].includes(command) || (command === "env" && args[1] === "git"));
			if (command === "stat" && state.statFailed) return { code: 1, stdout: "", stderr: "stat failed" };
			if (command === "find") assert.ok(args[0].startsWith(home + "/"));
			if (["mkdir", "rmdir"].includes(command)) assert.ok(args.at(-1).startsWith(home + "/"));
			if (command === "mkdir" && !args.includes("-p") && state.onReserve) return state.onReserve(args.at(-1));
			if (command === "env" && args[2] === "worktree" && state.onAdd) return state.onAdd(cwd, args);
			if (command === "git") state.beforeGit?.(cwd, args);
			const { status, stdout, stderr } = spawnSync(command, args, { cwd, env, encoding: "utf8", timeout });
			return { code: status, stdout, stderr };
		},
		knownAgents: () => agents,
		notify: message => state.notifications.push(message),
		panes: () => state.panes,
		terminals: () => [...state.terminals, ...state.panes.map(p => ({
			address: p.terminal, state: "live", cwd: p.cwd, program: p.program, foreground: { pid: 1234, cwd: p.cwd },
			...p.terminalInfo,
		}))],
		spaces: () => state.spaces,
		run: (name, args) => {
			if (name === "tab.rename") {
				const tab = state.spaces.flatMap(s => s.tabs).find(t => t.id === args.id);
				tab.named = !!args.name;
				tab.name = args.name || String(tab.index);
				return;
			}
			state.commands.push({ command: name, ...args });
			if (state.fail || name === "pane.focus") return;
			if (name === "space.new") state.spaces.push({ folder: args.folder, id: "created", tabs: [] });
			const space = state.spaces.find(s => s.id === (args.space ?? "created"));
			addTab(space, state.exit ? "zsh" : args.argv[0], args.name ?? args.tab, state.cwd ?? args.folder);
		},
		props: () => ({}), closeOverlay: () => { state.closed = true; }, openOverlay: null, hc: null,
		checking: () => false, focused: () => state.focus ?? null, pickFolder: () => state.picked ?? null, theme: () => ({}),
	};
	// Use a private ES module graph so the normal Node loader checks every named import.
	function nativeModule(name, code) {
		const dir = join(home, "node_modules", name);
		mkdirSync(dir, { recursive: true });
		writeFileSync(join(dir, "package.json"), JSON.stringify({ type: "module", exports: "./index.js" }));
		const path = join(dir, "index.js");
		writeFileSync(path, code);
		return pathToFileURL(path);
	}
	nativeModule("gpui-kit", "export class View {} export const div = null;");
	nativeModule("gpui-base", "export const Input = null, InputState = null, h_flex = null, v_flex = null;");
	const bridge = nativeModule("herdr", [
		"export const host = {};",
		...Object.keys(host).map(key => `export const ${key} = (...args) => host.${key}(...args);`),
	].join("\n"));
	const native = Object.assign((await import(bridge)).host, host);
	const entry = join(home, "main.mjs");
	writeFileSync(entry, source + "\nexport { baseLabels, branchName, promptFor, taskLabels, worktreeRoot, projectAt, checkout, localFolder, availableName };");
	const api = await import(pathToFileURL(entry));
	const view = new api.default();
	view.handle = { focus() {} };
	view.input = { value: () => "Fix login", blur() {}, focus() {} };
	state.load = async (folder, spaceFolder, terminal) => {
		let job;
		const cx = { notify() {}, spawn(fn) { job = fn(cx); return {}; } };
		view.load(cx, folder, spaceFolder, terminal);
		await job;
		assert.equal(view.error, "");
	};
	state.start = async (resend = false) => {
		let job;
		const cx = { notify() {}, sleep() { state.onPoll?.(); }, timer: { after: (_, fn) => fn() }, spawn(fn) { job = fn(cx); } };
		view.start(cx, resend);
		await job;
	};
	return { api, view, state, addTab, native, ...state };
}

test("Monitor verifies abtop, toggles across hot reload and restarts after quit", async t => {
	const { home, native, state } = await fixture(t);
	const entry = join(home, "monitor.mjs");
	writeFileSync(entry, readFileSync(join(root, "herdr/.config/herdr-app/mods/monitor/main.js")));
	let Monitor = (await import(pathToFileURL(entry))).default;
	const binary = join(home, ".local/bin/abtop");
	const name = "dotfiles-abtop";
	state.terminals.push({ address: "remote/t1", state: "live", name, argv: [binary] });
	let hash = "wrong", launches = 0, dialog, job;
	const cx = { spawn(fn) { job = fn(); } };
	native.readTextFile = () => '{"sha256":"patched"}';
	native.exec = () => ({ code: 0, stdout: hash + "  " + binary });
	native.hc = args => {
		assert.deepEqual(args.slice(-5), ["--cwd", home, "--", binary, "--mouse"]);
		assert.equal(args[args.indexOf("--name") + 1], name);
		assert.ok(args.includes("--no-parent") && args.includes("--rm"));
		const address = "t" + ++launches;
		state.terminals.push({ address, state: "live", name, argv: [binary] });
		return { code: 0, stdout: JSON.stringify({ address }) };
	};
	native.openOverlay = ({ layout }) => {
		const [bar, body] = layout.children;
		native.props = () => ({ overlay: "dialog", ...bar.content.props });
		dialog = new Monitor();
		dialog.init({}, cx);
		dialog.terminal = body.content.terminal;
		return "dialog";
	};
	native.closeOverlay = id => {
		if (id === "dialog") { dialog.close(); dialog = undefined; }
	};
	async function toggle() {
		native.props = () => ({ overlay: "launcher" });
		new Monitor().init({}, cx);
		await job;
	}
	await toggle();
	assert.match(state.notifications.pop().body, /Cannot verify abtop/);
	assert.equal(launches, 0);
	hash = "patched";
	await toggle();
	assert.equal(dialog.terminal, "t1");
	await toggle();
	assert.equal(dialog, undefined);
	await toggle();
	assert.equal(dialog.terminal, "t1");
	// Herdr recreates the title bar in place when the module reloads.
	Monitor = (await import(pathToFileURL(entry).href + "?reload")).default;
	dialog = new Monitor();
	dialog.init({}, cx);
	await toggle();
	assert.equal(dialog, undefined);
	await toggle();
	assert.equal(dialog.terminal, "t1");
	state.terminals.pop();
	native.closeOverlay("dialog");
	await toggle();
	assert.equal(dialog.terminal, "t2");
	assert.deepEqual(state.notifications, []);
});

async function finishFixture(t, { ignored = false, inUse = false } = {}) {
	const { home, native, state, api, git, repo } = await fixture(t);
	const mod = join(root, "herdr/.config/herdr-app/mods/finish-task");
	const entry = join(home, "finish.mjs");
	writeFileSync(entry, readFileSync(join(mod, "main.js")));
	mkdirSync(join(home, "mods"));
	symlinkSync(mod, join(home, "mods/finish-task"));
	const view = new (await import(pathToFileURL(entry))).default();
	const primary = repo("editor");
	const folder = join((await api.projectAt(primary)).parent, "fix-login");
	git(primary, "worktree", "add", "-q", "-b", "fix/login", folder);
	if (ignored) {
		writeFileSync(join(primary, ".git/info/exclude"), ".env\n");
		writeFileSync(join(folder, ".env"), "private");
	}
	if (inUse) git(primary, "worktree", "add", "-q", "--force", join(home, "other"), "fix/login");
	state.spaces.push({ id: "task", folder, tabs: [] });
	native.props = () => ({ space: "task" });
	native.run = (command, args) => {
		assert.equal(command, "space.close");
		assert.deepEqual(args, { id: "task", confirmed: true });
		state.spaces.length = 0;
	};
	native.exec = async (command, args) => {
		assert.equal(command, "/usr/bin/python3");
		assert.equal(args[3], folder);
		const { status, stdout, stderr } = spawnSync(command, args, {
			env: { ...process.env, HOME: home, XDG_CONFIG_HOME: join(home, ".config") }, encoding: "utf8",
		});
		return { code: status, stdout, stderr };
	};
	let job;
	const cx = { focus_handle: () => ({ focus() {} }), notify() {}, spawn(fn) { job = fn(cx); } };
	view.init({}, cx);
	await job;
	assert.equal(view.error, "");
	return { view, state, folder, primary, git, async finish() { view.finish(cx); await job; } };
}

test("Finish task requires acknowledgement and rejects ignored files changed since preview", async t => {
	const { view, state, folder, finish } = await finishFixture(t, { ignored: true });
	await finish();
	assert.equal(state.spaces.length, 1);
	assert.equal(view.error, "");
	view.ack = true;
	writeFileSync(join(folder, ".env"), "changed");
	await finish();
	assert.match(view.error, /changed/);
	assert.equal(state.spaces.length, 1);
	assert.equal(readFileSync(join(folder, ".env"), "utf8"), "changed");
});

test("Finish task keeps Git warnings visible when another checkout needs the branch", async t => {
	const { view, state, folder, finish } = await finishFixture(t, { inUse: true });
	await finish();
	assert.equal(existsSync(folder), false);
	assert.match(view.warning, /Check local branch fix\/login/);
	assert.equal(state.closed, false);
	assert.deepEqual(state.notifications, []);
	view.finish({ spawn: () => assert.fail("Cannot restart cleanup from a warning") });
});

test("Finish task closes the selected space and removes the merged local branch", async t => {
	const { view, state, folder, primary, git, finish } = await finishFixture(t);
	await finish();
	assert.equal(view.error, "");
	assert.equal(state.closed, true);
	assert.equal(state.spaces.length, 0);
	assert.equal(existsSync(folder), false);
	assert.equal(git(primary, "branch", "--list", "fix/login"), "");
	assert.deepEqual(state.notifications, [{ title: "Task finished", body: "Removed worktree and local branch." }]);
});

test("failed discovery keeps its diagnostic and disables Start Task until a valid project loads", async t => {
	const { view, repo, home, load, start, commands } = await fixture(t);
	// A damaged repository must not fall back to shared edits, even in a subfolder.
	mkdirSync(join(home, "broken/.git"), { recursive: true });
	mkdirSync(join(home, "broken/notes"));
	let job;
	const cx = { notify() {}, spawn(fn) { job = fn(cx); return {}; } };
	view.load(cx, join(home, "broken/notes"));
	await job;
	const message = view.error;
	assert.match(message, /\.git/);
	assert.equal(view.buttonDisabled("start"), true);
	assert.equal(view.buttonDisabled("choose"), false);
	await start();
	assert.equal(view.error, message);
	assert.equal(commands.length, 0);
	await load(repo("editor"));
	assert.equal(view.buttonDisabled("start"), false);
});

test("shared work folder launches Codex in a new tab with the original files", async t => {
	const { view, home, state, load, start, commands, addTab } = await fixture(t);
	const folder = join(home, "work/project notes");
	mkdirSync(folder, { recursive: true });
	writeFileSync(join(folder, "AGENTS.md"), "project rules");
	const space = { id: "project", active: true, folder, tabs: [] };
	state.spaces.push(space);
	addTab(space, "zsh", "shell");
	state.agentFolder = folder;
	await load(folder, folder, state.panes[0].terminal);
	assert.equal(view.project.shared, true);
	assert.equal(view.agent, "codex");
	assert.equal(view.buttonDisabled("start"), false);
	await start();
	assert.equal(state.closed, true, view.error);
	assert.equal(commands.length, 1);
	assert.equal(commands[0].command, "tab.new");
	assert.equal(commands[0].space, space.id);
	assert.equal(commands[0].folder, folder);
	assert.equal(commands[0].argv[0], "codex");
	assert.match(commands[0].task, /Fix login/);
	assert.match(commands[0].task, /shared folder/);
	assert.doesNotMatch(commands[0].task, /checkout/);
	assert.deepEqual(readdirSync(folder), ["AGENTS.md"]);
	assert.equal(existsSync(join(home, ".herdr")), false);
});

for (const inside of [false, true]) {
	test("shared tasks after cd " + (inside ? "inside" : "outside") + " a symlinked project use the right space", async t => {
		const { home, state, load, start, commands, addTab } = await fixture(t);
		const root = join(home, "notes");
		const folder = join(home, inside ? "notes/drafts" : "notes-other");
		mkdirSync(root);
		mkdirSync(folder);
		const space = { id: "project", active: true, folder: join(home, "alias"), tabs: [] };
		symlinkSync(root, space.folder);
		state.spaces.push(space);
		addTab(space, "zsh", "shell", folder);
		state.agentFolder = folder;
		await load(folder, space.folder, state.panes[0].terminal);
		await start();
		assert.equal(commands[0].command, inside ? "tab.new" : "space.new");
		assert.equal(commands[0].space, inside ? space.id : undefined);
		assert.equal(commands[0].folder, folder);
	});
}

test("picking a shared folder by physical path reuses its symlinked local space", async t => {
	const { home, state, load, start, commands, addTab } = await fixture(t);
	state.picked = join(home, "project notes");
	mkdirSync(state.picked);
	const space = { id: "project", folder: join(home, "alias"), tabs: [] };
	symlinkSync(state.picked, space.folder);
	state.spaces.push(
		{ id: "remote", machine: "remote", folder: state.picked, tabs: [] },
		{ id: "other", folder: home, tabs: [] },
		space,
	);
	addTab(space, "zsh", "shell");
	await load();
	await start();
	assert.equal(commands[0].command, "tab.new");
	assert.equal(commands[0].space, space.id);
	assert.equal(commands[0].folder, state.picked);
	assert.equal(space.tabs.length, 2);
});

test("a new shared space keeps the picked work symlink and defaults to Codex on later tasks", async t => {
	const { home, state, load, start, commands } = await fixture(t);
	const folder = join(home, "notes");
	mkdirSync(folder);
	mkdirSync(join(home, "work"));
	state.picked = join(home, "work/notes");
	symlinkSync(folder, state.picked);
	await load();
	await start();
	assert.equal(commands[0].argv[0], "codex");
	const space = state.spaces[0];
	state.agentFolder = folder;
	await load(folder, space.folder, state.panes[0].terminal);
	await start();
	assert.equal(commands[1].argv[0], "codex");
	assert.equal(space.folder, state.picked);
	assert.equal(commands[1].space, space.id);
	assert.equal(commands[1].folder, folder);
});

test("replacing a shared folder at the same path requires reselection", async t => {
	const { home, view, state, load, start, commands } = await fixture(t);
	state.picked = join(home, "notes");
	mkdirSync(state.picked);
	await load();
	renameSync(state.picked, state.picked + ".old");
	mkdirSync(state.picked);
	await start();
	assert.match(view.error, /Project folder changed/);
	assert.deepEqual(commands, []);
	await load();
	writeFileSync(join(state.picked, "new.md"), "ordinary edit");
	await start();
	assert.equal(commands[0].folder, state.picked);
});

test("a picked shared folder gets a local space and blank sessions have no initial prompt", async t => {
	const { repo, view, home, state, load, start, commands } = await fixture(t);
	await load(repo("work/editor"));
	view.options.install = true;
	view.input.value = () => "";
	state.picked = join(home, "personal");
	mkdirSync(state.picked);
	state.spaces.push({ id: "remote", machine: "remote", folder: state.picked, tabs: [] });
	await load();
	assert.equal(view.agent, "claude");
	await start();
	assert.equal(state.closed, true, view.error);
	assert.deepEqual(commands, [{ command: "space.new", machine: "", folder: state.picked, argv: ["claude"] }]);
});

test("shared folder rechecks the terminal and refuses a newly initialized repository", async t => {
	const { repo, view, home, state, load, start, commands } = await fixture(t);
	const folder = join(home, "notes");
	mkdirSync(folder);
	state.terminals.push({ address: "t1", state: "live", foreground: { pid: 4321 } });
	state.liveFolder = folder;
	await load(folder, folder, "t1");
	state.liveFolder = home;
	await start();
	assert.match(view.error, /Terminal directory changed/);
	state.liveFolder = folder;
	repo("notes");
	await start();
	assert.match(view.error, /Project folder changed/);
	assert.deepEqual(commands, []);
	await load(folder);
	assert.equal(view.project.current, folder);
	await start();
	assert.equal(state.closed, true, view.error);
	assert.notEqual(commands[0].folder, folder);
});

test("remote focus never auto-selects a matching local folder", async t => {
	const { api, state, repo } = await fixture(t);
	const folder = repo("editor");
	const space = { active: true, machine: null, folder };
	state.spaces.push(space);
	assert.equal(api.localFolder(), folder);
	state.focus = { terminal: "remote/t1", cwd: folder };
	assert.equal(api.localFolder(), null);
	state.focus = { terminal: "t2", shown: "remote/t1", cwd: folder };
	assert.equal(api.localFolder(), null);
	state.focus = { terminal: "t2", cwd: folder + "/src" };
	assert.equal(api.localFolder(), state.focus.cwd);
	space.machine = "remote";
	assert.equal(api.localFolder(), null);
});

test("auto-detection uses the live terminal directory before Herdr updates after cd", async t => {
	const { repo, load, view, state, start, commands, git } = await fixture(t);
	const old = repo("personal/editor");
	const current = repo("work/editor");
	state.terminals.push({ address: "t1", state: "live", foreground: { pid: 4321, cwd: old } });
	state.liveFolder = current;
	await load(old, old, "t1");
	assert.equal(view.project.current, current);
	assert.equal(view.agent, "codex");
	await start();
	assert.equal(commands[0].argv[0], "codex");
	assert.equal(git(old, "branch", "--list", "fix/login"), "");
	assert.equal(git(current, "branch", "--list", "fix/login"), "+ fix/login");
});

for (const source of ["terminal", "picker"]) {
	test("a nested repository created after " + source + " selection blocks checkout in the parent", async t => {
		const { repo, git, load, start, state, view, commands } = await fixture(t);
		const parent = repo("editor");
		const folder = join(parent, "lib");
		mkdirSync(folder);
		if (source === "terminal") {
			state.terminals.push({ address: "t1", state: "live", foreground: { pid: 4321 } });
			state.liveFolder = folder;
			await load(folder, parent, "t1");
		} else {
			state.picked = folder;
			await load();
		}
		assert.equal(view.project.current, parent);
		repo("editor/lib");
		await start();
		assert.match(view.error, /Repository changed/);
		assert.equal(commands.length, 0);
		assert.equal(git(parent, "branch", "--list"), "* main");
		assert.equal(git(folder, "branch", "--list"), "* main");
		state.picked = folder;
		await load();
		await start();
		assert.equal(state.closed, true, view.error);
		assert.equal(git(folder, "branch", "--list", "fix/login"), "+ fix/login");
	});
}

for (const reason of ["changed", "unreadable", "closed"]) {
	test("terminal directory blocks checkout until an explicit folder selection when " + reason, async t => {
		const { repo, load, view, state, start, commands, git } = await fixture(t);
		const original = repo("personal/editor");
		const current = repo("work/editor");
		state.terminals.push({ address: "t1", state: "live", foreground: { pid: 4321, cwd: original } });
		state.liveFolder = original;
		await load(original, original, "t1");
		if (reason === "closed") state.terminals = [];
		else state.liveFolder = reason === "changed" ? current : null;
		await start();
		assert.match(view.error, /Choose a folder/);
		assert.equal(commands.length, 0);
		assert.equal(git(original, "branch", "--list", "fix/login"), "");
		state.picked = original;
		await load();
		view.agent = "codex";
		await start();
		assert.equal(commands[0].argv[0], "codex");
		assert.equal(git(original, "branch", "--list", "fix/login"), "+ fix/login");
	});
}

test("base labels preserve suffixes and distinguish matching abbreviated names", async t => {
	const { api } = await fixture(t);
	const labels = (...names) => api.baseLabels(names.map(name => ({ name })));
	assert.deepEqual(labels("main"), ["main"]);
	const [a, b] = labels("feature/long-prefix-A", "feature/long-prefix-B");
	assert.ok(a.endsWith("-A") && b.endsWith("-B"));
	for (const [first, second] of [
		["feature/one-identical-suffix", "feature/two-identical-suffix"],
		["Detached HEAD", "Detached HEAD"],
	]) {
		const [primary, current] = labels(first, second);
		assert.match(primary, /^Primary/);
		assert.match(current, /^Current/);
	}
});

test("Trello is opt-in per repository, including linked worktrees and project switches", async t => {
	const { view, state, home, git, repo, load, commands, start } = await fixture(t);
	const project = repo("editor");
	const linked = join(home, "linked");
	git(project, "worktree", "add", "-q", "-b", "feature", linked);
	await load(project);
	assert.equal(view.trelloEnabled(), false);
	const key = "new-task.trello:" + join(project, ".git");
	state.preferences = { [key]: true };
	assert.equal(view.trelloEnabled(), true);
	await load(linked);
	assert.equal(view.trelloEnabled(), true);
	for (const text of ["", "  ", "https://trello.com/c/abc123"]) {
		view.input.value = () => text;
		assert.equal(view.buttonDisabled("create"), true);
	}
	view.input.value = () => "Fix login";
	assert.equal(view.buttonDisabled("create"), false);
	view.options.create = true;
	await load(repo("other"));
	assert.equal(view.trelloEnabled(), false);
	assert.equal(view.options.create, undefined);
	await load(project);
	view.options.create = true;
	state.preferences[key] = false;
	await start();
	assert.doesNotMatch(commands[0].task, /Check Trello/);
	assert.match(commands[0].task, /Do not write to Trello/);
});

test("shared projects use their physical folder for Trello and keep the setting after cd inside", async t => {
	const { view, state, home, load, start, commands, addTab } = await fixture(t);
	const folder = join(home, "notes");
	const alias = join(home, "alias");
	mkdirSync(join(folder, "drafts"), { recursive: true });
	symlinkSync(folder, alias);
	state.preferences = { ["new-task.trello:" + folder]: true };
	const space = { id: "notes", folder: alias, tabs: [] };
	state.spaces.push(space);
	addTab(space, "zsh", "shell");
	state.agentFolder = home;
	await load(home, alias, state.panes[0].terminal);
	assert.equal(view.trelloEnabled(), false);
	state.agentFolder = join(folder, "drafts");
	await load(state.agentFolder, alias, state.panes[0].terminal);
	assert.equal(view.trelloEnabled(), true);
	view.options.create = true;
	state.spaces.push({ id: "drafts", folder: state.agentFolder, tabs: [] });
	await start();
	assert.match(view.error, /Trello project changed/);
	assert.deepEqual(commands, []);
	await load(alias);
	assert.equal(view.trelloEnabled(), true);
	view.options.create = true;
	await start();
	assert.match(commands[0].task, /Check Trello/);
});

for (const enabled of [false, true]) {
	test("cd into an open shared project uses its own Trello setting, enabled=" + enabled, async t => {
		const { view, state, home, load, start, commands, addTab } = await fixture(t);
		const parent = { id: "notes", folder: join(home, "notes"), tabs: [] };
		const child = join(parent.folder, "drafts");
		mkdirSync(child, { recursive: true });
		const alias = join(home, "alias");
		symlinkSync(child, alias);
		state.spaces.push(parent, { id: "drafts", folder: enabled ? alias : child, tabs: [] });
		state.preferences = { ["new-task.trello:" + parent.folder]: !enabled, ["new-task.trello:" + child]: enabled };
		addTab(parent, "zsh", "shell", child);
		state.agentFolder = child;
		await load(child, parent.folder, state.panes[0].terminal);
		assert.equal(view.trelloEnabled(), enabled);
		view.options.create = true;
		await start();
		assert.equal(commands[0].space, "drafts");
		assert.equal(commands[0].task.includes("Check Trello"), enabled);
	});
}

test("task text, blank sessions, Trello URLs and opt-in instructions", async t => {
	const { api } = await fixture(t);
	assert.equal(api.branchName("Fix BŁĄD", "id"), "fix/blad");
	assert.equal(api.branchName("Add sidebar", "id"), "feat/sidebar");
	assert.equal(api.branchName("", "id"), "task/id");
	assert.equal(api.promptFor("", {}), "");
	assert.equal(api.promptFor("", { create: true }), "");
	assert.match(api.promptFor("", { create: true, install: true }), /Do not write to Trello/);
	const url = "https://trello.com/c/abc123/12-Fix-Login?ref=mail";
	assert.equal(api.branchName(url), "task/fix-login-abc123");
	assert.equal(api.branchName("https://trello.com/c/abc123"), "task/abc123");
	const card = api.promptFor(url, { create: true });
	assert.match(card, /through MCP/);
	assert.match(card, /Do not write to Trello/);
	assert.doesNotMatch(card, /create one/);
	const task = api.promptFor("Fix login", { create: true, install: true, server: true });
	assert.match(task, /Check Trello/);
	assert.match(task, /Install project dependencies/);
	assert.match(task, /Start the development server/);
	assert.match(task, /No commits, pushes or PRs without approval/);
});

test("blank task labels distinguish interactive sessions from optional agent requests", async t => {
	const { api } = await fixture(t);
	for (const options of [{}, { install: false, server: false }, { install: true }, { server: true }, { install: true, server: true }]) {
		const { hint, preview } = api.taskLabels("", options);
		const interactive = api.promptFor("", options) === "";
		assert.equal(/interactive/i.test(hint), interactive);
		assert.equal(/interactive/i.test(preview), interactive);
		if (!interactive) {
			assert.match(hint, /selected requests/i);
			assert.match(preview, /selected requests/i);
		}
	}
	assert.equal(api.taskLabels("Fix login", { install: true }).preview, "Fix login");
});

test("worktree paths follow the native preference and reject invalid paths", async t => {
	const { api, state, home } = await fixture(t);
	assert.equal(await api.worktreeRoot(), join(home, ".herdr/worktrees"));
	for (const [directory, expected] of [["~", home], ["~/my trees/", home + "/my trees"], ["/data/trees", "/data/trees"]]) {
		state.settings = JSON.stringify({ worktrees: { directory } });
		assert.equal(await api.worktreeRoot(), expected);
	}
	for (const directory of ["", "relative", 123]) {
		state.settings = JSON.stringify({ worktrees: { directory } });
		await assert.rejects(api.worktreeRoot(), /worktrees.directory/);
	}
});

test("same-named repositories stay separate and linked checkouts share a project directory", async t => {
	const { api, repo, git } = await fixture(t);
	const add = async (dir, branch) => {
		const project = await api.projectAt(dir);
		return api.checkout(project, project.bases[0], branch);
	};
	const a = await add(repo("work/editor"), "fix/login");
	const b = await add(repo("personal/editor"), "fix/login");
	assert.notEqual(a.folder, b.folder);
	git(a.folder, "commit", "-qm", "local", "--allow-empty");
	const linked = await add(a.folder, "fix/login");
	assert.equal(linked.folder, a.folder + "-2");
	assert.equal(git(linked.folder, "rev-parse", "HEAD"), git(a.folder, "rev-parse", "main"));
});

test("a submodule and its linked checkout resolve the same primary folder and base", async t => {
	const { repo, git, load, start, view, state, commands } = await fixture(t);
	const parent = repo("work/editor");
	const lib = join(parent, "lib");
	git(parent, "-c", "protocol.file.allow=always", "submodule", "add", "-q", repo("source"), "lib");
	await load(lib);
	assert.equal(view.project.primary, lib);
	assert.equal(view.agent, "codex");
	const directory = view.project.parent;
	await start();
	assert.equal(state.closed, true, view.error);
	const linked = commands[0].folder;
	git(linked, "commit", "-qm", "linked change", "--allow-empty");
	await load(linked);
	assert.equal(view.project.primary, lib);
	assert.equal(view.project.parent, directory);
	assert.deepEqual(view.project.bases.map(b => b.sha), [lib, linked].map(dir => git(dir, "rev-parse", "HEAD")));
});

for (const [area, agent] of [["work", "codex"], ["personal", "claude"]]) {
	test("a submodule in a linked " + area + " checkout inherits the superproject agent", async t => {
		const { repo, git, home, load, start, view, state, commands } = await fixture(t);
		const parent = repo(area + "/editor");
		git(parent, "-c", "protocol.file.allow=always", "submodule", "add", "-q", repo("source"), "lib");
		git(parent, "commit", "-qm", "add lib");
		const linked = join(home, area === "work" ? "personal" : "work", "linked");
		git(parent, "worktree", "add", "-q", "-b", "other", linked);
		git(linked, "-c", "protocol.file.allow=always", "submodule", "update", "--init", "--quiet");
		const lib = join(linked, "lib");
		await load(lib);
		assert.equal(view.agent, agent);
		assert.equal(view.project.primary, lib);
		await start();
		assert.equal(state.closed, true, view.error);
		assert.equal(commands[0].argv[0], agent);
		assert.equal(git(commands[0].folder, "rev-parse", "HEAD"), git(lib, "rev-parse", "HEAD"));
		assert.equal(git(parent, "branch", "--list", "fix/login"), "");
		await load(commands[0].folder);
		assert.equal(view.agent, agent);
	});
}

for (const name of ["metadata.git", "metadata/.git"]) {
	test("separate Git directory supports primary and linked checkouts: " + name, async t => {
		const { repo, git, api, home, load, view, start, state, commands } = await fixture(t);
		const dir = repo("work/editor");
		mkdirSync(join(home, "metadata"));
		git(dir, "init", "-q", "--separate-git-dir", join(home, name));
		await load(dir);
		assert.equal(view.project.primary, dir);
		assert.equal(view.agent, "codex");
		const parent = view.project.parent;
		await start();
		assert.equal(state.closed, true, view.error);
		const linked = commands[0].folder;
		git(linked, "commit", "-qm", "linked change", "--allow-empty");
		const project = await api.projectAt(linked);
		assert.equal(project.parent, parent);
		assert.deepEqual(project.bases.map(b => b.sha), [dir, linked].map(d => git(d, "rev-parse", "HEAD")));
		const second = await api.checkout(project, project.bases[0], "fix/login");
		assert.equal(second.folder, linked + "-2");
		assert.equal(git(second.folder, "rev-parse", "HEAD"), git(dir, "rev-parse", "HEAD"));
	});
}

test("a missing checkout registered after discovery reserves its path without a stray branch", async t => {
	const { repo, git, api, state } = await fixture(t);
	const dir = repo("editor");
	const stale = await api.projectAt(dir);
	const folder = join(stale.parent, "fix-login");
	git(dir, "worktree", "add", "-q", "-b", "other", folder);
	git(dir, "worktree", "lock", "--reason", "offline", folder);
	renameSync(folder, folder + "-offline");
	state.spaces.push({ folder: folder + "-2", id: "late", tabs: [] });
	const result = await api.checkout(stale, stale.bases[0], "fix/login");
	assert.equal(result.branch, "fix/login-3");
	assert.equal(result.folder, folder + "-3");
	assert.equal(git(dir, "branch", "--list", "fix/login", "fix/login-2"), "");
	assert.match(git(dir, "worktree", "list", "--porcelain"), /locked offline/);
});

test("unborn branches reserve exact names and namespaces even after discovery", async t => {
	const { repo, git, api, home } = await fixture(t);
	const dir = repo("editor");
	const other = join(home, "other");
	git(dir, "worktree", "add", "-q", "-b", "other", other);
	const stale = await api.projectAt(dir);
	git(other, "switch", "-q", "--orphan", "fix/login");
	writeFileSync(join(other, "new"), "staged");
	git(other, "add", "new");
	const before = git(other, "status", "--porcelain=v2", "--branch");
	assert.match(before, /branch.oid \(initial\)/);
	const fresh = await api.projectAt(dir);
	assert.equal(api.availableName("fix/login", fresh), "fix/login-2");
	assert.equal(api.availableName("fix", fresh), "fix-2");
	const result = await api.checkout(stale, stale.bases[0], "fix/login");
	assert.equal(result.branch, "fix/login-2");
	assert.equal(git(other, "status", "--porcelain=v2", "--branch"), before);
	assert.equal(git(dir, "branch", "--list", "fix/login"), "");
});

for (const primary of [true, false]) {
	test("a committed base remains usable when the " + (primary ? "primary" : "linked") + " branch is unborn", async t => {
		const { repo, git, home, view, load, start, commands, state } = await fixture(t);
		const dir = repo("editor");
		const linked = join(home, "other");
		git(dir, "worktree", "add", "-q", "-b", "other", linked);
		const [orphan, base] = primary ? [dir, linked] : [linked, dir];
		git(orphan, "switch", "-q", "--orphan", "fix");
		await load(linked);
		assert.deepEqual(view.project.bases.map(b => b.dir), [base]);
		await start();
		assert.equal(state.closed, true, view.error);
		assert.equal(git(commands[0].folder, "rev-parse", "HEAD"), git(base, "rev-parse", "HEAD"));
		assert.equal(git(commands[0].folder, "branch", "--show-current"), "fix-login");
		assert.equal(git(orphan, "branch", "--list", "fix"), "");
	});
}

for (const alias of ["fix/login", "fix"]) {
	test("a dangling alias at " + alias + " cannot change another checkout's unborn branch", async t => {
		const { repo, git, home, load, start, view, state, commands } = await fixture(t);
		const dir = repo("editor");
		const other = join(home, "other");
		git(dir, "worktree", "add", "-q", "-b", "other", other);
		git(other, "switch", "-q", "--orphan", "unborn");
		writeFileSync(join(other, "new"), "staged");
		git(other, "add", "new");
		const before = git(other, "status", "--porcelain=v2", "--branch");
		await load(dir);
		const ref = "refs/heads/" + alias;
		git(dir, "symbolic-ref", ref, "refs/heads/unborn");
		await start();
		assert.equal(git(other, "status", "--porcelain=v2", "--branch"), before);
		assert.equal(git(dir, "symbolic-ref", ref), "refs/heads/unborn");
		assert.equal(state.closed, true, view.error);
		assert.equal(git(commands[0].folder, "branch", "--show-current"), alias === "fix" ? "fix-login" : "fix/login-2");
	});
}

for (const conflict of ["orphan", "dangling alias"]) {
	test("a late " + conflict + " during the ref scan cannot initialize another checkout", async t => {
		const { repo, git, home, load, start, view, state, commands } = await fixture(t);
		const dir = repo("editor");
		const other = join(home, "other");
		git(dir, "worktree", "add", "-q", "-b", "other", other);
		await load(dir);
		let scans = 0;
		let before;
		state.beforeGit = (cwd, args) => {
			if (cwd !== dir || args[0] !== "for-each-ref" || ++scans !== 2) return;
			const name = conflict === "orphan" ? "fix/login" : "unborn";
			git(other, "switch", "-q", "--orphan", name);
			writeFileSync(join(other, "draft"), "unfinished");
			git(other, "add", "draft");
			if (conflict === "dangling alias") git(dir, "symbolic-ref", "refs/heads/fix/login", "refs/heads/unborn");
			before = git(other, "status", "--porcelain=v2", "--branch");
		};
		await start();
		assert.match(before, /branch.oid \(initial\)/);
		assert.equal(git(other, "status", "--porcelain=v2", "--branch"), before);
		if (conflict === "dangling alias") assert.equal(git(dir, "symbolic-ref", "refs/heads/fix/login"), "refs/heads/unborn");
		assert.equal(state.closed, true, view.error);
		assert.equal(commands.length, 1);
		assert.equal(git(commands[0].folder, "branch", "--show-current"), "fix/login-2");
	});
}

test("dangling descendant aliases reserve successive names without changing their targets", async t => {
	const { repo, git, load, start, view, state, commands } = await fixture(t);
	const dir = repo("editor");
	const aliases = ["refs/heads/fix/login/sub", "refs/heads/fix/login-2/nested/sub"];
	for (const ref of aliases) git(dir, "symbolic-ref", ref, "refs/heads/unborn");
	await load(dir);
	await start();
	assert.equal(state.closed, true, view.error);
	assert.equal(git(commands[0].folder, "branch", "--show-current"), "fix/login-3");
	for (const ref of aliases) assert.equal(git(dir, "symbolic-ref", ref), "refs/heads/unborn");
	assert.equal(git(dir, "branch", "--list", "unborn"), "");
	assert.equal(git(dir, "worktree", "list").split("\n").length, 2);
});

test("manual retries remember dangling descendants and recheck them in the same project", async t => {
	const { api, repo, git, load, start, view, state, commands } = await fixture(t);
	const dir = repo("editor");
	const names = ["fix/login", "fix/login-2", "fix/login-3"];
	for (const name of names) git(dir, "symbolic-ref", "refs/heads/" + name + "/sub", "refs/heads/unborn");
	await load(dir);
	await start();
	assert.match(view.error, /Multiple checkout conflicts/);
	assert.equal(commands.length, 0);
	assert.equal(api.availableName("fix/login", view.project), "fix/login-4");
	await start();
	assert.equal(state.closed, true, view.error);
	assert.equal(git(commands[0].folder, "branch", "--show-current"), "fix/login-4");
	assert.equal(git(dir, "worktree", "list").split("\n").length, 2);
	await load(repo("other"));
	assert.equal(api.availableName("fix/login", view.project), "fix/login");
});

test("manual retry releases a removed alias", async t => {
	const { repo, git, load, start, view, state, commands } = await fixture(t);
	const dir = repo("editor");
	const ref = "refs/heads/fix/login/sub";
	git(dir, "symbolic-ref", ref, "refs/heads/unborn");
	await load(dir);
	const fail = (_, args) => {
		assert.equal(args.at(-3), "fix/login-2");
		return { code: 1, stderr: "checkout failed" };
	};
	// Let Git discover the first alias before simulating a failure on the second attempt.
	state.beforeGit = (_, args) => {
		if (args.at(-1) === ref) state.onAdd = fail;
	};
	await start();
	assert.equal(view.error, "checkout failed");
	git(dir, "symbolic-ref", "--delete", ref);
	state.beforeGit = state.onAdd = undefined;
	await start();
	assert.equal(state.closed, true, view.error);
	assert.equal(git(commands[0].folder, "branch", "--show-current"), "fix/login");
});

test("an unrelated ref lock failure never triggers a suffix retry during a concurrent fetch", async t => {
	const { repo, git, load, start, view, state, commands } = await fixture(t);
	const dir = repo("editor");
	await load(dir);
	let attempts = 0;
	state.onAdd = () => {
		attempts++;
		git(dir, "update-ref", "refs/remotes/origin/fix/login", "main");
		return { code: 1, stderr: "fatal: cannot lock ref 'refs/heads/fix/login': Permission denied" };
	};
	await start();
	assert.match(view.error, /Permission denied/);
	assert.equal(attempts, 1);
	assert.equal(commands.length, 0);
});

test("a tag named HEAD does not mask the checkout branch or commit", async t => {
	const { repo, git, load, start, view, state, commands } = await fixture(t);
	const dir = repo("editor");
	// Newer Git rejects creating this legacy name through "git tag".
	git(dir, "update-ref", "refs/tags/HEAD", "refs/heads/main");
	git(dir, "commit", "-qm", "newer than tag", "--allow-empty");
	await load(dir);
	await start();
	assert.equal(state.closed, true, view.error);
	assert.equal(git(commands[0].folder, "symbolic-ref", "HEAD"), "refs/heads/fix/login");
	assert.equal(git(dir, "rev-parse", "fix/login"), git(dir, "rev-parse", "main"));
});

test("an empty repository still needs a first commit", async t => {
	const { repo, git, api } = await fixture(t);
	const dir = repo("editor");
	git(dir, "switch", "-q", "--orphan", "empty");
	await assert.rejects(api.projectAt(dir), /No checkout with a base commit/);
});

test("losing the only base before refresh clears the stale selection until another project loads", async t => {
	const { repo, git, view, load, start, commands } = await fixture(t);
	const dir = repo("editor");
	await load(dir);
	git(dir, "switch", "-q", "--orphan", "empty");
	await start();
	assert.match(view.error, /base commit/);
	assert.equal(view.project, null);
	assert.equal(view.buttonDisabled("start"), true);
	assert.equal(view.buttonDisabled("choose"), false);
	assert.equal(commands.length, 0);
	await load(repo("other"));
	assert.equal(view.buttonDisabled("start"), false);
});

test("branch prefixes, descendants and a competing branch created after discovery", async t => {
	const { api, repo, git } = await fixture(t);
	const dir = repo("lab");
	git(dir, "branch", "fix");
	git(dir, "branch", "fix-login/nested");
	git(dir, "branch", "feat/login/nested");
	const project = await api.projectAt(dir);
	const add = name => api.checkout(project, project.bases[0], name);
	assert.equal((await add("fix/login")).branch, "fix-login-2");
	git(dir, "branch", "feat/login-2");
	assert.equal((await add("feat/login")).branch, "feat/login-3");
});

for (const blocker of ["fix", "fix/login/sub"]) {
	test("a concurrent local branch at " + blocker + " still triggers namespace fallback", async t => {
		const { api, repo, git } = await fixture(t);
		const dir = repo("editor");
		const stale = await api.projectAt(dir);
		git(dir, "branch", blocker);
		const result = await api.checkout(stale, stale.bases[0], "fix/login");
		assert.equal(result.branch, blocker === "fix" ? "fix-login" : "fix/login-2");
	});
}

test("overlapping remote names reserve each possible branch name", async t => {
	const { api, repo, git, home, load, view, start, commands, state } = await fixture(t);
	const origin = repo("origin");
	git(origin, "branch", "fix/login");
	const dir = join(home, "editor");
	git(home, "clone", "-q", origin, dir);
	// Model an existing checkout even when Git disallows adding overlapping remotes.
	git(dir, "config", "remote.origin/fix.url", join(home, "fork"));
	git(dir, "config", "remote.origin/fix.fetch", "+refs/heads/*:refs/remotes/origin/fix/*");
	git(dir, "update-ref", "refs/remotes/origin/fix/fix/login-2", "refs/heads/main");
	await load(dir);
	assert.equal(api.availableName("fix/login", view.project), "fix/login-3");
	assert.equal(api.availableName("fix/fix/login-2", view.project), "fix/fix/login-2-2");
	await start();
	assert.equal(state.closed, true, view.error);
	assert.equal(git(commands[0].folder, "branch", "--show-current"), "fix/login-3");
});

test("remote-tracking names and namespaces are reserved across remotes without fetching", async t => {
	const { api, repo, git, home, load, view, start, commands, state } = await fixture(t);
	const origin = repo("origin");
	const fork = repo("fork");
	git(origin, "branch", "fix/login");
	git(origin, "branch", "feat");
	git(fork, "branch", "fix/login-2/sub");
	git(fork, "branch", "feat-login");
	const dir = join(home, "editor");
	git(home, "clone", "-q", origin, dir);
	git(dir, "remote", "add", "team/fork", fork);
	git(dir, "fetch", "-q", "team/fork");
	git(origin, "branch", "fix/login-3");
	await load(dir);
	assert.equal(api.availableName("fix/login", view.project), "fix/login-3");
	assert.equal(api.availableName("feat/login", view.project), "feat-login-2");
	assert.equal(api.availableName("fix/sub", view.project), "fix/sub");
	git(dir, "fetch", "-q", "origin");
	await start();
	assert.equal(state.closed, true, view.error);
	assert.equal(git(commands[0].folder, "branch", "--show-current"), "fix/login-4");
	assert.equal(git(dir, "branch", "--list", "fix/login"), "");
});

test("custom fetch destinations reserve the source branch names, including partial wildcards and exact mappings", async t => {
	const { api, repo, git, load, view, start, commands, state } = await fixture(t);
	const origin = repo("origin");
	for (const name of ["fix/login", "fix/login-2", "fix/login-3", "fix/login-4/sub"]) git(origin, "branch", name);
	const dir = repo("editor");
	git(dir, "remote", "add", "origin", origin);
	git(dir, "config", "remote.origin.fetch", "+refs/heads/fix/login:refs/remotes/origin/branches/login");
	git(dir, "config", "--add", "remote.origin.fetch", "refs/heads/fix/login-2:refs/cache/exact");
	git(dir, "config", "--add", "remote.origin.fetch", "+refs/heads/fix/login-*:refs/cache/task-*-tip");
	git(dir, "fetch", "-q", "origin");
	await load(dir);
	assert.equal(api.availableName("fix/login", view.project), "fix/login-5");
	assert.equal(api.availableName("branches/login", view.project), "branches/login");
	await start();
	assert.equal(state.closed, true, view.error);
	assert.equal(git(commands[0].folder, "branch", "--show-current"), "fix/login-5");
});

test("abbreviated fetch mappings distinguish upstream branches from local destinations and tags", async t => {
	const { api, repo, git } = await fixture(t);
	const origin = repo("origin");
	git(origin, "branch", "fix/login");
	git(origin, "branch", "fix/login-2");
	git(origin, "tag", "fix/login-3");
	const dir = repo("editor");
	git(dir, "remote", "add", "origin", origin);
	git(dir, "config", "remote.origin.fetch", "fix/login:remotes/origin/other");
	git(dir, "config", "--add", "remote.origin.fetch", "refs/heads/fix/login-2:local");
	git(dir, "config", "--add", "remote.origin.fetch", "refs/tags/*:remotes/origin/*");
	git(dir, "fetch", "-q", "origin");
	const project = await api.projectAt(dir);
	assert.equal(api.availableName("fix/login", project), "fix/login-3");
	assert.equal(api.availableName("local", project), "local-2");
});

for (const exclusion of ["^refs/heads/fix/login", "^refs/heads/fix/*in"]) {
	test("negative fetch mapping " + exclusion + " applies only to its own remote", async t => {
		const { api, repo, git, load, start, view, commands } = await fixture(t);
		const origin = repo("origin");
		git(origin, "branch", "feat/login");
		const dir = repo("editor");
		git(dir, "remote", "add", "origin", origin);
		git(dir, "config", "--add", "remote.origin.fetch", "+refs/heads/feat/*:refs/remotes/origin/fix/*");
		git(dir, "config", "--add", "remote.origin.fetch", exclusion);
		git(dir, "fetch", "-q", "origin");
		await load(dir);
		assert.equal(api.availableName("fix/login", view.project), "fix/login");
		assert.equal(api.availableName("feat/login", view.project), "feat/login-2");
		const fork = repo("fork");
		git(fork, "branch", "fix/login");
		git(dir, "remote", "add", "fork", fork);
		git(dir, "fetch", "-q", "fork");
		await start();
		assert.equal(git(commands[0].folder, "branch", "--show-current"), "fix/login-2");
	});
}

test("a fetch during the last worktree check reserves the new branch before Git creates it", async t => {
	const { repo, git, load, start, state, view, commands } = await fixture(t);
	const origin = repo("origin");
	git(origin, "branch", "fix/login");
	const dir = repo("editor");
	git(dir, "remote", "add", "origin", origin);
	git(dir, "config", "remote.origin.fetch", "+refs/heads/*:refs/remotes/origin/branches/*");
	await load(dir);
	let lists = 0;
	state.beforeGit = (cwd, args) => {
		if (cwd === dir && args[0] === "worktree" && ++lists === 2) git(dir, "fetch", "-q", "origin");
	};
	await start();
	assert.equal(state.closed, true, view.error);
	assert.equal(git(commands[0].folder, "branch", "--show-current"), "fix/login-2");
	assert.equal(git(dir, "branch", "--list", "fix/login"), "");
});

test("a remote-tracking ref appearing during a failed checkout is not a leftover local branch", async t => {
	const { repo, git, load, view, start, state } = await fixture(t);
	const dir = repo("editor");
	await load(dir);
	state.onAdd = () => {
		git(dir, "update-ref", "refs/remotes/origin/fix/login", "main");
		return { code: 1, stderr: "checkout failed" };
	};
	await start();
	assert.equal(view.error, "checkout failed");
	assert.equal(view.review, undefined);
	state.onAdd = undefined;
	await start();
	assert.equal(state.closed, true, view.error);
	assert.equal(view.pending.branch, "fix/login-2");
});

test("a changed base must be reviewed before any new worktree is created", async t => {
	const { api, view, repo, git, start, commands } = await fixture(t);
	const dir = repo("lab");
	view.project = await api.projectAt(dir);
	git(dir, "commit", "-qm", "new", "--allow-empty");
	await start();
	assert.match(view.error, /Base changed/);
	assert.equal(commands.length, 0);
	assert.equal(git(dir, "branch", "--list"), "* main");
	await start();
	assert.equal(git(commands[0].folder, "rev-parse", "HEAD"), git(dir, "rev-parse", "main"));
});

for (const change of ["primary commit", "linked branch", "linked orphan"]) {
	test("the final worktree check pauses on a changed " + change + " and updates the selection", async t => {
		const { repo, git, home, load, start, state, view, commands } = await fixture(t);
		const dir = repo("editor");
		const linked = join(home, "linked");
		git(dir, "worktree", "add", "-q", "-b", "other", linked);
		await load(linked);
		view.base = change === "primary commit" ? 0 : 1;
		let lists = 0;
		state.beforeGit = (cwd, args) => {
			if (cwd !== linked || args[0] !== "worktree" || ++lists !== 2) return;
			if (change === "primary commit") git(dir, "commit", "-qm", "advance", "--allow-empty");
			else if (change === "linked branch") git(linked, "branch", "-m", "renamed");
			else git(linked, "switch", "-q", "--orphan", "new");
		};
		await start();
		assert.match(view.error, /Base changed/);
		assert.equal(commands.length, 0);
		assert.equal(git(dir, "branch", "--list", "fix/*"), "");
		const selected = view.project.bases[view.base];
		assert.equal(selected.name, change === "linked branch" ? "renamed" : "main");
		assert.equal(selected.sha, git(selected.dir, "rev-parse", "HEAD"));
		await start();
		assert.equal(state.closed, true, view.error);
		assert.equal(git(commands[0].folder, "rev-parse", "HEAD"), selected.sha);
	});
}

for (const late of [false, true]) {
	test(late ? "late space creation prevents a second launch" : "launch retry reuses the checkout", async t => {
		const { api, view, repo, git, start, commands, state, addTab } = await fixture(t);
		const dir = repo("lab");
		view.project = await api.projectAt(dir);
		state.fail = true;
		await start();
		assert.match(view.error, /did not confirm/);
		assert.equal(state.closed, false);
		state.fail = false;
		if (late) {
			state.spaces.push({ folder: commands[0].folder, id: "late", tabs: [] });
			addTab(state.spaces[0], "claude", commands[0].tab);
		}
		await start();
		if (!late) {
			assert.equal(commands.length, 1);
			assert.equal(state.closed, false);
			await start(true);
		}
		assert.equal(state.closed, true);
		assert.equal(commands.length, 2);
		assert.equal(commands[1].command, late ? "pane.focus" : "space.new");
		if (!late) assert.deepEqual(commands[1], { ...commands[0], tab: commands[1].tab });
		assert.equal(state.spaces[0].tabs[0].named, false);
		assert.equal(git(dir, "branch", "--list", "fix/*").trim(), "+ fix/login");
	});
}

for (const [reason, stat] of [
	["exited", null], ["zombie", "1234 (agent) Z 200 1234 200 34816 1234 0"],
	["stopped", "1234 (agent) T 200 1234 200 34816 1234 0"],
	["stopped by a debugger", "1234 (agent) t 200 1234 200 34816 1234 0"],
	["background", "1234 (agent) S 200 1234 200 34816 200 0"],
]) {
	test("a cached pane cannot confirm startup when the agent is " + reason, async t => {
		const { repo, load, start, state, commands, view } = await fixture(t);
		await load(repo("editor"));
		state.processStat = stat;
		await start();
		assert.equal(state.closed, false);
		assert.match(view.error, /confirm|busy/);
		assert.equal(commands.length, 1);
		state.processStat = "1234 (agent (worker)) S 200 1234 200 34816 1234 0";
		await start();
		assert.equal(state.closed, true, view.error);
		assert.equal(commands.filter(c => c.argv).length, 1);
	});
}

for (const reason of ["elsewhere", "unreadable"]) {
	test("a cached pane cannot confirm startup when the live process directory is " + reason, async t => {
		const { repo, load, start, state, view, commands } = await fixture(t);
		const dir = repo("editor");
		await load(dir);
		state.agentFolder = reason === "elsewhere" ? dir : "";
		await start();
		assert.equal(state.panes[0].cwd, commands[0].folder);
		assert.equal(state.closed, false);
		assert.match(view.error, /confirm/);
		state.agentFolder = commands[0].folder;
		await start();
		assert.equal(state.closed, true, view.error);
		assert.deepEqual(commands.map(c => c.command), ["space.new", "pane.focus"]);
	});
}

for (const [scenario, change, reportAt = 1] of [
	["live foreground child", null],
	["first report on poll 18 leaves only three original samples", null, 18],
	["first report after the original timeout", null, 30],
	["first report on the final startup poll", null, 60],
	["no report before the extended timeout", null, Infinity],
	["stale status after exit", s => { s.processStat = null; }],
	["other foreground program", s => { s.processStat = s.processStat.replace("codex", "node"); }],
	["stopped Codex", s => { s.processStat = s.processStat.replace(") S", ") T"); }],
	["unrelated parent", s => { s.processStat = s.processStat.replace("4321", "1111"); }],
	["other terminal", s => { s.processStat = s.processStat.replace("34815", "34816"); }],
	["shell in another folder", s => { s.liveFolder = s.home; }],
	["readable agent in another folder", s => { s.agentFolder = s.home; }],
	["missing agent report", s => { s.panes[0].app = null; }],
]) {
	test("Codex without Herdr foreground metadata: " + scenario, async t => {
		const { repo, load, start, state, view, commands } = await fixture(t);
		await load(repo("work/editor"));
		state.shellStat = "4321 (zsh) S 100 4321 4321 34815 1234 0";
		state.processStat = "1234 (codex) S 4321 1234 4321 34815 1234 0";
		state.agentFolder = "";
		let polls = 0;
		state.onPoll = () => {
			if (++polls !== 1 && polls !== reportAt) return;
			const reported = polls >= reportAt;
			state.liveFolder = commands[0].folder;
			Object.assign(state.panes[0], {
				app: reported ? "codex" : null, status: reported ? "working" : null,
				terminalInfo: { pid: 4321, foreground: null, reported },
			});
			change?.(state);
		};
		await start();
		const confirmed = !change && Number.isFinite(reportAt);
		assert.equal(state.closed, confirmed, view.error);
		if (confirmed) assert.equal(polls, reportAt + 3);
		else {
			if (!Number.isFinite(reportAt)) assert.equal(polls, 60);
			assert.match(view.error, /Could not confirm Codex/);
			await start(true);
			assert.match(view.error, /busy/);
		}
		assert.equal(commands.length, 1);
	});
}

for (const [scenario, stop] of [
	["Codex returns to the shell", s => { s.panes[0].program = { key: "zsh", shell: true }; }],
	["the shell returns before its pane updates", s => { s.panes[0].terminalInfo.program = { key: "zsh", shell: true }; }],
	["the terminal exits before its pane updates", s => { s.panes[0].terminalInfo.state = "exited"; }],
	["the tab closes", s => { s.spaces[0].tabs = []; s.panes = []; }],
]) {
	test("the extended Codex wait ends when " + scenario, async t => {
		const { repo, load, start, state, view, commands } = await fixture(t);
		await load(repo("work/editor"));
		let polls = 0;
		state.onPoll = () => {
			if (++polls === 1) state.panes[0].terminalInfo = { foreground: null, reported: false };
			if (polls === 21) stop(state);
		};
		await start();
		assert.equal(polls, 21);
		assert.equal(state.closed, false);
		assert.match(view.error, /Could not confirm Codex/);
		assert.equal(commands.length, 1);
	});
}

test("rechecking a slow shell follows the original terminal without sending the task twice", async t => {
	const { repo, load, start, state, commands } = await fixture(t);
	await load(repo("editor"));
	state.exit = true;
	await start();
	assert.equal(state.closed, false);
	state.exit = false;
	let polls = 0;
	state.onPoll = () => {
		if (++polls === 3) state.panes[0].program = { key: "claude", shell: false };
	};
	await start();
	assert.equal(state.closed, true);
	assert.equal(commands.filter(c => c.argv).length, 1);
	assert.equal(polls, 6);
});

test("a startup wrapper blocks resend but Check again waits for the agent", async t => {
	const { repo, load, start, state, view, commands } = await fixture(t);
	await load(repo("editor"));
	state.exit = true;
	await start();
	const pane = state.panes[0];
	pane.program = { key: "program", shell: false };
	let polls = 0;
	state.onPoll = () => {
		if (++polls === 3) pane.program = { key: "claude", shell: false };
	};
	await start(true);
	assert.match(view.error, /busy/);
	assert.equal(polls, 0);
	await start();
	assert.equal(state.closed, true, view.error);
	assert.equal(polls, 6);
	assert.deepEqual(commands.slice(1), [{ command: "pane.focus", pane: pane.pane }]);
});

test("rechecking a late launch focuses its pane even when another tab in the same space is selected", async t => {
	const { repo, load, start, state, addTab, commands } = await fixture(t);
	await load(repo("editor"));
	state.exit = true;
	await start();
	const space = state.spaces[0];
	space.active = true;
	addTab(space, "zsh", "Shell");
	space.tabs[1].active = true;
	state.panes[0].program = { key: "claude", shell: false };
	await start();
	assert.equal(state.closed, true);
	assert.deepEqual(commands.slice(1), [{ command: "pane.focus", pane: state.panes[0].pane }]);
});

test("live local agents without panes block resend only in this checkout", async t => {
	const { repo, load, start, state, view, commands } = await fixture(t);
	await load(repo("editor"));
	state.exit = true;
	await start();
	state.exit = false;
	const { folder } = commands[0];
	const agent = { address: "t5", state: "live", cwd: folder, program: { key: "codex", shell: false } };
	for (const terminal of [agent, { ...agent, parent: "t3", cwd: folder + "/src" }]) {
		state.terminals = [terminal];
		await start(true);
		assert.match(view.error, /busy/);
		assert.equal(commands.length, 1);
		assert.equal(state.closed, false);
	}
	state.terminals = [
		{ ...agent, address: "remote/t5" },
		{ ...agent, state: "finished" },
		{ ...agent, cwd: folder + "-2" },
		{ ...agent, program: { key: "zsh", shell: true } },
	];
	await start(true);
	assert.equal(state.closed, true);
	assert.equal(commands[1].command, "tab.new");
});

test("resend follows a parked agent's foreground directory after it changes folders", async t => {
	const { repo, load, start, state, view, commands } = await fixture(t);
	const dir = repo("editor");
	await load(dir);
	state.exit = true;
	await start();
	state.exit = false;
	const { folder } = commands[0];
	const agent = { address: "t5", state: "live", program: { key: "codex", shell: false } };
	state.terminals = [{ ...agent, cwd: dir, foreground: { cwd: join(folder, "src") } }];
	await start(true);
	assert.match(view.error, /busy/);
	assert.equal(commands.length, 1);
	state.terminals = [{ ...agent, cwd: folder, foreground: { cwd: dir } }];
	await start(true);
	assert.equal(state.closed, true, view.error);
	assert.equal(commands[1].command, "tab.new");
});

for (const action of ["Start Task", "Launch anyway", "Retry launch"]) {
	test(action + " checks parked processes before sending the first task", async t => {
		const { repo, git, load, start, state, view, commands } = await fixture(t);
		const dir = repo("editor");
		await load(dir);
		const folder = join(view.project.parent, "fix-login");
		if (action === "Launch anyway") {
			writeFileSync(join(dir, ".git/hooks/post-checkout"), "#!/bin/sh\nexit 1\n", { mode: 0o755 });
			await start();
			assert.ok(view.pending.warning);
		} else if (action === "Retry launch") {
			state.beforeGit = (cwd, args) => {
				if (cwd === folder && args[0] === "rev-parse") throw new Error("verification timeout");
			};
			await start();
			assert.match(view.error, /verification timeout/);
			state.beforeGit = undefined;
		}
		state.terminals = [{ address: "t5", state: "live", cwd: dir, program: { key: "codex", shell: false },
			foreground: { pid: 5678, cwd: dir } }];
		state.parkedFolder = folder;
		await start();
		assert.match(view.error, /busy/);
		assert.equal(commands.length, 0);
		assert.equal(state.closed, false);
		state.parkedFolder = dir;
		await start();
		assert.equal(state.closed, true, view.error);
		assert.equal(commands.length, 1);
		assert.equal(commands[0].folder, folder);
		assert.equal(git(dir, "worktree", "list").split("\n").length, 2);
	});
}

for (const change of ["enters", "leaves", "appears"]) {
	test("resend refreshes a parked worker that " + change + " during checkout verification", async t => {
		const { repo, load, start, state, view, commands } = await fixture(t);
		const dir = repo("editor");
		await load(dir);
		state.exit = true;
		await start();
		state.exit = false;
		const { folder } = commands[0];
		const initial = change === "leaves" ? folder : dir;
		const worker = { address: "t5", state: "live", cwd: dir, program: { key: "codex", shell: false },
			foreground: { pid: 5678, cwd: initial } };
		state.parkedFolder = initial;
		if (change !== "appears") state.terminals = [worker];
		state.beforeGit = (cwd, args) => {
			if (cwd !== folder || args[0] !== "rev-parse") return;
			state.beforeGit = undefined;
			state.parkedFolder = change === "leaves" ? dir : join(folder, "src");
			if (change === "appears") state.terminals = [worker];
			else worker.foreground.cwd = state.parkedFolder;
		};
		await start(true);
		if (change === "leaves") {
			assert.equal(state.closed, true, view.error);
			assert.equal(commands[1].command, "tab.new");
		} else {
			assert.match(view.error, /busy/);
			assert.equal(commands.length, 1);
			assert.equal(state.closed, false);
		}
	});
}

test("a parked worker that keeps moving pauses launch until the next manual retry", async t => {
	const { repo, load, start, state, view, commands } = await fixture(t);
	const dir = repo("editor");
	await load(dir);
	const folder = join(view.project.parent, "fix-login");
	const worker = { address: "t5", state: "live", cwd: dir, program: { key: "codex", shell: false },
		foreground: { pid: 5678, cwd: dir } };
	state.terminals = [worker];
	state.parkedFolder = dir;
	state.beforeGit = (cwd, args) => {
		if (cwd !== folder || args[0] !== "rev-parse") return;
		state.parkedFolder = worker.foreground.cwd === dir ? folder : dir;
		worker.foreground.cwd = state.parkedFolder;
	};
	await start();
	assert.match(view.error, /terminals changed/);
	assert.equal(state.parkedReads, 2);
	assert.equal(commands.length, 0);
	state.beforeGit = undefined;
	await start();
	assert.equal(state.closed, true, view.error);
	assert.equal(commands[0].folder, folder);
});

test("resend checks a parked process's live directory even when Herdr's foreground snapshot is stale", async t => {
	const { repo, load, start, state, view, commands } = await fixture(t);
	const dir = repo("editor");
	await load(dir);
	state.exit = true;
	await start();
	state.exit = false;
	const { folder } = commands[0];
	const agent = { address: "t5", state: "live", cwd: dir, program: { key: "codex", shell: false },
		foreground: { pid: 5678, cwd: dir } };
	state.terminals = [agent];
	await start();
	assert.equal(state.parkedReads, undefined);
	assert.equal(commands.length, 1);
	for (const path of [folder, join(folder, "src")]) {
		state.parkedFolder = path;
		await start(true);
		assert.match(view.error, /busy/);
		assert.equal(commands.length, 1);
		assert.equal(state.closed, false);
	}
	agent.foreground.cwd = folder;
	state.parkedFolder = "";
	await start(true);
	assert.match(view.error, /busy/);
	assert.equal(commands.length, 1);
	state.parkedFolder = dir;
	await start(true);
	assert.equal(state.closed, true, view.error);
	assert.equal(commands[1].command, "tab.new");
});

test("resend never inspects local PIDs from remote, finished or shell terminals", async t => {
	const { repo, load, start, state, commands } = await fixture(t);
	const dir = repo("editor");
	await load(dir);
	state.exit = true;
	await start();
	state.exit = false;
	state.parkedFolder = commands[0].folder;
	const agent = { address: "t5", state: "live", cwd: dir, program: { key: "codex", shell: false },
		foreground: { pid: 5678, cwd: dir } };
	state.terminals = [
		{ ...agent, address: "remote/t5" },
		{ ...agent, state: "finished" },
		{ ...agent, program: { key: "zsh", shell: true } },
	];
	await start(true);
	assert.equal(state.parkedReads, undefined);
	assert.equal(state.closed, true);
	assert.equal(commands[1].command, "tab.new");
});

for (const path of ["", "/src"]) {
	test("an agent in another local space blocks resending at the checkout" + path, async t => {
		const { repo, load, start, state, commands, view, addTab } = await fixture(t);
		const dir = repo("editor");
		await load(dir);
		state.fail = true;
		await start();
		state.fail = false;
		state.spaces.push({ folder: dir, id: "other", tabs: [] });
		addTab(state.spaces[0], "codex", "Elsewhere", commands[0].folder + path);
		await start(true);
		assert.match(view.error, /busy/);
		assert.equal(commands.length, 1);
		assert.equal(state.closed, false);
	});
}

test("a late launch can be found by terminal cwd outside its space root", async t => {
	const { repo, load, start, state, commands, addTab } = await fixture(t);
	const dir = repo("editor");
	await load(dir);
	state.fail = true;
	await start();
	state.fail = false;
	state.spaces.push({ folder: dir, id: "late", tabs: [] });
	addTab(state.spaces[0], "claude", commands[0].tab, commands[0].folder);
	await start(true);
	assert.deepEqual(commands[1], { command: "pane.focus", pane: state.panes[0].pane });
	assert.equal(commands.filter(c => c.argv).length, 1);
	assert.equal(state.closed, true);
});

for (const ours of [true, false]) {
	test(ours ? "retry finds a late agent in the second space" : "a busy second space blocks a duplicate launch", async t => {
		const { repo, load, start, view, state, addTab, commands } = await fixture(t);
		await load(repo("editor"));
		state.fail = true;
		await start();
		state.fail = false;
		const { folder, tab } = commands[0];
		state.spaces.push({ folder, id: "shell", tabs: [] }, { folder, id: "late", tabs: [] });
		addTab(state.spaces[0], "zsh", "Shell");
		addTab(state.spaces[1], "claude", ours ? tab : "Other task");
		await start();
		assert.equal(state.closed, ours);
		assert.equal(commands.filter(c => c.argv).length, 1);
		if (ours) assert.deepEqual(commands[1], { command: "pane.focus", pane: state.panes[1].pane });
		else assert.match(view.error, /busy/);
	});
}

test("a split terminal cannot confirm a launch after the original terminal returned to its shell", async t => {
	const { repo, load, start, view, state, commands } = await fixture(t);
	await load(repo("editor"));
	state.exit = true;
	await start();
	assert.match(view.error, /Could not confirm/);
	const original = state.panes[0];
	state.panes.push({ ...original, terminal: "split", program: { key: "claude", shell: false } });
	await start();
	assert.match(view.error, /busy/);
	assert.equal(state.closed, false);
	assert.equal(commands.length, 1);
});

test("a stale space cannot swallow a new task for the same provider", async t => {
	const { repo, load, view, start, state, addTab, commands } = await fixture(t);
	const dir = repo("editor");
	await load(dir);
	const folder = join(view.project.parent, "fix-login");
	state.spaces.push({ folder, id: "stale", tabs: [] });
	addTab(state.spaces[0], "claude", "Claude Code", dir);
	await start();
	assert.equal(commands[0].command, "space.new");
	assert.equal(commands[0].folder, folder + "-2");
	assert.match(commands[0].task, /Fix login/);
	assert.equal(state.closed, true);
});

for (const mismatch of ["wrong checkout", "unrelated tab"]) {
	test("a retry cannot claim a running agent in the " + mismatch, async t => {
		const { repo, load, start, state, addTab, view, commands } = await fixture(t);
		const dir = repo("editor");
		await load(dir);
		if (mismatch === "wrong checkout") state.cwd = dir;
		else state.fail = true;
		await start();
		assert.equal(state.closed, false);
		if (state.fail) {
			state.fail = false;
			state.spaces.push({ folder: commands[0].folder, id: "late", tabs: [] });
			addTab(state.spaces[0], "claude", "Claude Code");
		}
		await start();
		assert.match(view.error, /busy/);
		assert.equal(commands.length, 1);
		assert.equal(state.closed, false);
	});
}

test("a changed checkout HEAD requires confirmation for each new commit", async t => {
	const { repo, git, load, start, commands, state, view } = await fixture(t);
	await load(repo("editor"));
	state.fail = true;
	await start();
	state.fail = false;
	const { folder } = commands[0];
	for (const message of ["first", "second"]) {
		git(folder, "commit", "-qm", message, "--allow-empty");
		await start();
		assert.match(view.error, /HEAD changed/);
		assert.ok(view.error.includes(git(folder, "rev-parse", "HEAD").slice(0, 8)));
		assert.equal(commands.length, 1);
		assert.equal(state.closed, false);
	}
	await start(true);
	assert.equal(commands[1].folder, folder);
	assert.equal(state.closed, true);
});

test("resend pauses when HEAD changes between the two checkout checks", async t => {
	const { repo, git, load, start, commands, state, view } = await fixture(t);
	await load(repo("editor"));
	state.exit = true;
	await start();
	state.exit = false;
	const { folder } = commands[0];
	state.beforeGit = (cwd, args) => {
		if (cwd !== folder || args[0] !== "worktree" || args[1] !== "list") return;
		state.beforeGit = undefined;
		git(folder, "commit", "-qm", "concurrent change", "--allow-empty");
	};
	await start(true);
	assert.match(view.error, /HEAD changed/);
	assert.ok(view.error.includes(git(folder, "rev-parse", "HEAD").slice(0, 8)));
	assert.equal(commands.length, 1);
	await start();
	assert.equal(commands.length, 1);
	await start(true);
	assert.equal(commands[1].folder, folder);
	assert.equal(state.closed, true);
});

test("closing the dialog cancels repository discovery", async t => {
	const { view, state, repo } = await fixture(t);
	let cancelled = false;
	view.load({ spawn: () => ({ cancel() { cancelled = true; } }) }, repo("lab"));
	view.cancel();
	assert.ok(cancelled && state.closed);
});

test("the task window ignores cancel during worktree creation and warns on forced closure", async t => {
	const manifest = JSON.parse(readFileSync(join(root, "herdr/.config/herdr-app/mods/new-task/mod.json"), "utf8"));
	assert.equal(manifest.overlay.kind, "window");
	const { view, repo, load, start, state, notifications } = await fixture(t);
	await load(repo("editor"));
	state.onAdd = (_, args) => {
		view.cancel();
		assert.equal(state.closed, false);
		assert.equal(notifications.length, 0);
		view.close();
		assert.ok(notifications[0].body.includes(args.at(-2)));
		return { code: 1, stderr: "interrupted" };
	};
	await start();
	assert.match(view.error, /interrupted/);
	assert.equal(notifications.length, 1);
});

test("successful completion closes without an interruption warning", async t => {
	const { view, repo, load, start, state, notifications } = await fixture(t);
	await load(repo("editor"));
	await start();
	assert.equal(state.closed, true);
	view.close();
	assert.equal(notifications.length, 0);
});

test("renaming a branch keeps its folder reserved without leaving a stray ref", async t => {
	const { api, repo, git } = await fixture(t);
	const dir = repo("editor");
	const initial = await api.projectAt(dir);
	const first = await api.checkout(initial, initial.bases[0], "fix/login");
	git(first.folder, "branch", "-m", "fix/renamed");
	const fresh = await api.projectAt(dir);
	const second = await api.checkout(fresh, fresh.bases[0], "fix/login");
	assert.equal(second.folder, first.folder + "-2");
	assert.equal(git(dir, "branch", "--list", "fix/login"), "");
});

test("an unrelated directory cannot be claimed even if it is empty", async t => {
	const { api, repo, git } = await fixture(t);
	const dir = repo("editor");
	const project = await api.projectAt(dir);
	mkdirSync(join(project.parent, "fix-login"), { recursive: true });
	const checkout = await api.checkout(project, project.bases[0], "fix/login");
	assert.equal(checkout.branch, "fix/login-2");
	assert.equal(git(dir, "branch", "--list", "fix/login"), "");
});

for (const occupant of ["empty directory", "worktree from another repository"]) {
	test("a concurrent " + occupant + " wins the checkout path without a stray branch", async t => {
		const { repo, git, load, start, view, state, commands } = await fixture(t);
		const dir = repo("editor");
		const other = repo("other");
		await load(dir);
		const folder = join(view.project.parent, "fix-login");
		let scans = 0;
		state.beforeGit = (cwd, args) => {
			if (cwd !== dir || args[0] !== "for-each-ref" || ++scans !== 2) return;
			if (occupant === "empty directory") mkdirSync(folder);
			else git(other, "worktree", "add", "-q", "-b", "other", folder);
		};
		await start();
		assert.equal(git(dir, "branch", "--list", "fix/login"), "");
		if (occupant === "empty directory") assert.deepEqual(readdirSync(folder), []);
		else assert.equal(git(folder, "branch", "--show-current"), "other");
		assert.equal(state.closed, true, view.error);
		assert.equal(commands.length, 1);
		assert.equal(commands[0].folder, folder + "-2");
		assert.equal(git(commands[0].folder, "branch", "--show-current"), "fix/login-2");
	});
}

for (const change of ["replaced", "populated"]) {
	test("a directory " + change + " after reservation is skipped before branch creation", async t => {
		const { repo, git, load, start, view, state, commands } = await fixture(t);
		const dir = repo("editor");
		await load(dir);
		const folder = join(view.project.parent, "fix-login");
		state.beforeGit = (_, args) => {
			if (args[0] !== "symbolic-ref" || args.at(-1) !== "refs/heads/fix/login") return;
			state.beforeGit = undefined;
			if (change === "populated") writeFileSync(join(folder, "draft"), "keep");
			else {
				renameSync(folder, folder + "-moved");
				mkdirSync(folder);
			}
		};
		await start();
		assert.equal(git(dir, "branch", "--list", "fix/login"), "");
		if (change === "populated") assert.equal(readFileSync(join(folder, "draft"), "utf8"), "keep");
		else assert.deepEqual(readdirSync(folder), []);
		assert.equal(state.closed, true, view.error);
		assert.equal(commands[0].folder, folder + "-2");
	});
}

test("a reservation error without an occupant stops before branch creation", async t => {
	const { repo, git, load, start, view, state, commands } = await fixture(t);
	const dir = repo("editor");
	await load(dir);
	state.onReserve = () => ({ code: 1, stderr: "No space left on device" });
	await start();
	assert.match(view.error, /No space left on device/);
	assert.equal(git(dir, "branch", "--list", "fix/*"), "");
	assert.equal(commands.length, 0);
});

for (const change of ["unchanged", "populated", "replaced"]) {
	test("failed checkout releases only its own empty reservation when " + change, async t => {
		const { repo, load, start, view, state, commands } = await fixture(t);
		await load(repo("editor"));
		const folder = join(view.project.parent, "fix-login");
		state.onAdd = () => {
			assert.deepEqual(readdirSync(folder), []);
			if (change === "populated") writeFileSync(join(folder, "draft"), "keep");
			if (change === "replaced") {
				renameSync(folder, folder + "-moved");
				mkdirSync(folder);
			}
			return { code: 1, stderr: "checkout failed" };
		};
		await start();
		assert.equal(view.error, "checkout failed");
		assert.equal(existsSync(folder), change !== "unchanged");
		if (change === "populated") assert.equal(readFileSync(join(folder, "draft"), "utf8"), "keep");
		state.onAdd = undefined;
		await start();
		assert.equal(state.closed, true, view.error);
		assert.equal(commands[0].folder, change === "unchanged" ? folder : folder + "-2");
	});
}

test("occupied folders do not consume Git conflict retries", async t => {
	const { api, repo, git } = await fixture(t);
	const dir = repo("editor");
	const project = await api.projectAt(dir);
	for (const name of ["fix-login", "fix-login-2", "fix-login-3"]) {
		mkdirSync(join(project.parent, name), { recursive: true });
	}
	symlinkSync("missing", join(project.parent, "fix-login-4"));
	git(dir, "branch", "fix/login-5");
	const result = await api.checkout(project, project.bases[0], "fix/login");
	assert.equal(result.branch, "fix/login-6");
});

test("a file blocking the parent directory leaves no orphan branches on retry", async t => {
	const { repo, git, load, start, view, commands } = await fixture(t);
	const dir = repo("editor");
	await load(dir);
	mkdirSync(join(view.project.parent, ".."), { recursive: true });
	writeFileSync(view.project.parent, "keep");
	await start();
	await start();
	assert.ok(view.error);
	assert.equal(commands.length, 0);
	assert.equal(git(dir, "branch", "--list"), "* main");
	assert.equal(readFileSync(view.project.parent, "utf8"), "keep");
});

test("a failing post-checkout hook preserves a single checkout and requires explicit launch", async t => {
	const { repo, git, view, load, start, commands } = await fixture(t);
	const dir = repo("editor");
	writeFileSync(join(dir, ".git/hooks/post-checkout"), '#!/bin/sh\nprintf "%300s\\n" starting >&2\necho "cache already exists" >&2\nexit 1\n',
		{ mode: 0o755 });
	await load(dir);
	await start();
	assert.match(view.error, /cache already exists/);
	assert.equal(commands.length, 0);
	assert.equal(git(dir, "worktree", "list").split("\n").length, 2);
	const folder = view.pending.folder;
	await start();
	assert.equal(commands[0].folder, folder);
	assert.equal(git(dir, "worktree", "list").split("\n").length, 2);
});

for (const probe of ["worktree", "for-each-ref"]) {
	test("failed checkout followed by a failed " + probe + " inspection blocks duplicate retries", async t => {
		const { git, repo, view, load, start, state, commands } = await fixture(t);
		const dir = repo("editor");
		await load(dir);
		state.onAdd = (cwd, args) => {
			if (probe === "worktree") git(cwd, "worktree", "add", "-q", ...args.slice(4));
			else git(cwd, "branch", args.at(-3), args.at(-1));
			state.beforeGit = (_, args) => {
				if (args[0] === probe) throw new Error("inspection timed out");
			};
			return { code: 1, stderr: "checkout failed" };
		};
		await start();
		assert.match(view.review.message, /inspection timed out/);
		assert.match(view.review.message, /fix\/login/);
		assert.match(view.review.message, /checkout failed/);
		state.beforeGit = state.onAdd = undefined;
		await start();
		assert.equal(commands.length, 0);
		assert.equal(git(dir, "branch", "--list", "fix/login-2"), "");
		assert.equal(git(dir, "worktree", "list").split("\n").length, probe === "worktree" ? 2 : 1);
	});
}

test("an interrupted worktree add with HEAD but no checkout never offers launch", async t => {
	const { git, repo, view, load, start, state, commands } = await fixture(t);
	const dir = repo("editor");
	writeFileSync(join(dir, "tracked"), "tracked");
	git(dir, "add", "tracked");
	git(dir, "commit", "-qm", "add tracked file");
	await load(dir);
	state.onAdd = (cwd, args) => {
		git(cwd, "worktree", "add", "--lock", "--reason", "initializing", "--no-checkout", "-q", ...args.slice(4));
		return { code: -1, stderr: "timeout" };
	};
	await start();
	assert.match(git(dir, "worktree", "list", "--porcelain"), /locked initializing/);
	assert.match(view.review.message, /initializing/);
	assert.equal(view.pending, undefined);
	assert.equal(view.buttonDisabled("start"), true);
	await start();
	assert.equal(commands.length, 0);
	assert.equal(git(dir, "worktree", "list").split("\n").length, 2);
});

test("resend checks the initialization lock even when branch and HEAD still match", async t => {
	const { git, repo, view, load, start, state, commands } = await fixture(t);
	const dir = repo("editor");
	await load(dir);
	state.exit = true;
	await start();
	git(dir, "worktree", "lock", "--reason", "initializing", commands[0].folder);
	await start(true);
	assert.match(view.review.message, /initializing/);
	assert.equal(commands.length, 1);
});

test("a hook reporting a branch conflict cannot trigger more worktree creation", async t => {
	const { repo, git, view, load, start, commands } = await fixture(t);
	const dir = repo("editor");
	writeFileSync(join(dir, ".git/hooks/post-checkout"), '#!/bin/sh\ngit branch "$(git branch --show-current)"\n',
		{ mode: 0o755 });
	await load(dir);
	await start();
	assert.match(view.review.message, /fix-login/);
	assert.match(view.review.message, /already exists/);
	await start();
	assert.equal(commands.length, 0);
	assert.equal(git(dir, "worktree", "list").split("\n").length, 2);
	assert.equal(git(dir, "branch", "--list", "fix/*"), "+ fix/login");
});

for (const filter of ["false", 'git branch "$(git branch --show-current)"']) {
	test("a failed smudge filter cannot create a second branch: " + filter, async t => {
		const { repo, git, view, load, start, commands } = await fixture(t);
		const dir = repo("editor");
		writeFileSync(join(dir, ".gitattributes"), "asset filter=trial\n");
		writeFileSync(join(dir, "asset"), "asset");
		git(dir, "add", ".gitattributes", "asset");
		git(dir, "commit", "-qm", "add filtered asset");
		git(dir, "config", "filter.trial.smudge", filter);
		git(dir, "config", "filter.trial.required", "true");
		await load(dir);
		await start();
		assert.match(view.review.message, /Branch fix\/login exists/);
		assert.match(view.review.message, /smudge filter/);
		await start();
		assert.equal(commands.length, 0);
		assert.equal(git(dir, "worktree", "list").split("\n").length, 1);
		assert.equal(git(dir, "branch", "--list", "fix/*"), "fix/login");
		assert.equal(git(dir, "rev-parse", "fix/login"), git(dir, "rev-parse", "main"));
	});
}

for (const action of ["check", "resend", "launch anyway"]) {
	test(action + " refuses a recreated worktree with identical branch and commit", async t => {
		const { repo, git, load, start, state, view, commands } = await fixture(t);
		const dir = repo("editor");
		const hook = join(dir, ".git/hooks/post-checkout");
		if (action === "launch anyway") writeFileSync(hook, "#!/bin/sh\nexit 1\n", { mode: 0o755 });
		await load(dir);
		state.exit = true;
		await start();
		const { folder, branch, sha } = view.pending;
		if (action === "launch anyway") writeFileSync(hook, "#!/bin/sh\nexit 0\n");
		git(dir, "worktree", "remove", folder);
		git(dir, "worktree", "add", "-q", folder, branch);
		assert.equal(git(folder, "rev-parse", "HEAD"), sha);
		writeFileSync(join(folder, "draft"), "keep");
		state.exit = false;
		await start(action === "resend");
		assert.match(view.review.message, /Checkout replaced/);
		assert.equal(view.buttonDisabled("start"), true);
		assert.equal(commands.length, action === "launch anyway" ? 0 : 1);
		assert.equal(readFileSync(join(folder, "draft"), "utf8"), "keep");
	});
}

test("new files in the original worktree do not invalidate a resend", async t => {
	const { repo, load, start, state, view, commands } = await fixture(t);
	await load(repo("editor"));
	state.exit = true;
	await start();
	writeFileSync(join(view.pending.folder, "draft"), "keep");
	state.exit = false;
	await start(true);
	assert.equal(state.closed, true, view.error);
	assert.equal(commands[1].folder, commands[0].folder);
});

test("failed identity capture after checkout prevents another checkout or launch", async t => {
	const { repo, git, load, start, state, view, commands } = await fixture(t);
	const dir = repo("editor");
	await load(dir);
	state.statFailed = true;
	await start();
	assert.match(view.review.message, /Cannot identify/);
	state.statFailed = false;
	await start();
	assert.equal(commands.length, 0);
	assert.equal(git(dir, "worktree", "list").split("\n").length, 2);
});

for (const replacement of ["different repository", "symlink", "renamed branch"]) {
	test("retry refuses a changed checkout: " + replacement, async t => {
		const { repo, git, load, start, commands, state, view } = await fixture(t);
		await load(repo("editor"));
		state.fail = true;
		await start();
		const { folder, branch, sha } = view.pending;
		if (replacement === "renamed branch") {
			git(folder, "branch", "-m", "other");
		} else if (replacement === "symlink") {
			git(state.home + "/editor", "worktree", "move", folder, folder + "-moved");
			symlinkSync(folder + "-moved", folder);
		} else {
			renameSync(folder, folder + "-original");
			const other = repo("other");
			git(other, "fetch", "-q", folder + "-original", branch);
			git(other, "worktree", "add", "-q", "-b", branch, folder, "FETCH_HEAD");
			assert.equal(git(folder, "branch", "--show-current"), branch);
			assert.equal(git(folder, "rev-parse", "HEAD"), sha);
		}
		state.fail = false;
		await start();
		assert.match(view.error, /repository or branch changed/);
		assert.equal(commands.length, 1);
	});
}

test("company checkouts default to Codex, personal to Claude, with manual override", async t => {
	const { repo, load, view, start, commands } = await fixture(t);
	await load(repo("personal/editor"));
	assert.equal(view.agent, "claude");
	await load(repo("work/editor"));
	assert.equal(view.agent, "codex");
	view.agent = "claude";
	await start();
	assert.deepEqual(commands[0].argv, ["claude"]);
});

test("a symlinked work directory defaults to Codex for primary and linked checkouts only", async t => {
	const { home, repo, load, view, start, commands } = await fixture(t);
	const dir = repo("data/company/editor");
	symlinkSync("data/company", join(home, "work"));
	await load(repo("data/company-personal/editor"));
	assert.equal(view.agent, "claude");
	await load(join(home, "work/editor"));
	assert.equal(view.project.primary, dir);
	assert.equal(view.agent, "codex");
	await start();
	assert.equal(commands[0].argv[0], "codex");
	await load(commands[0].folder);
	assert.equal(view.agent, "codex");
});

test("a primary checkout selected through a project symlink under work defaults to Codex", async t => {
	const { home, repo, load, view, start, commands } = await fixture(t);
	const dir = repo("data/editor");
	const alias = join(home, "work/project");
	mkdirSync(join(home, "work"));
	mkdirSync(join(dir, "src"));
	symlinkSync(dir, alias);
	await load(dir);
	assert.equal(view.agent, "claude");
	const parent = view.project.parent;
	await load(join(alias, "src"));
	assert.equal(view.agent, "codex");
	assert.equal(view.project.primary, dir);
	assert.equal(view.project.parent, parent);
	await start();
	assert.equal(commands[0].argv[0], "codex");
});

test("a physical terminal cwd uses the work space alias only for the same project", async t => {
	const { home, repo, load, view } = await fixture(t);
	const dir = repo("data/editor");
	const alias = join(home, "work/project");
	mkdirSync(join(home, "work"));
	mkdirSync(join(dir, "src"));
	symlinkSync(dir, alias);
	await load(join(dir, "src"), alias);
	assert.equal(view.agent, "codex");
	await load(repo("data/editor-other"), alias);
	assert.equal(view.agent, "claude");
});

test("a symlinked work space includes nested repositories", async t => {
	const { home, repo, load, view } = await fixture(t);
	const dir = repo("data/team/editor");
	const alias = join(home, "work/team");
	mkdirSync(join(home, "work"));
	symlinkSync(join(home, "data/team"), alias);
	await load(dir, alias);
	assert.equal(view.agent, "codex");
});

test("leaving a symlinked work space for its enclosing repository restores Claude", async t => {
	const { home, repo, load, view } = await fixture(t);
	const outer = repo("personal");
	const inner = repo("personal/editor");
	const alias = join(home, "work/editor");
	mkdirSync(join(home, "work"));
	symlinkSync(inner, alias);
	await load(outer, alias);
	assert.equal(view.agent, "claude");
});

test("work aliases for linked personal checkouts keep the primary provider", async t => {
	const { home, repo, git, load, view } = await fixture(t);
	const dir = repo("personal/editor");
	const linked = join(home, "linked");
	git(dir, "worktree", "add", "-q", "-b", "topic", linked);
	mkdirSync(join(home, "work"));
	const alias = join(home, "work/project");
	symlinkSync(linked, alias);
	await load(alias);
	assert.equal(view.agent, "claude");
	await load(linked, alias);
	assert.equal(view.agent, "claude");
});

test("missing Codex blocks worktree creation", async t => {
	const { repo, load, git, agents, view, start, commands } = await fixture(t);
	const dir = repo("work/editor");
	agents.find(a => a.key === "codex").installed = false;
	await load(dir);
	await start();
	assert.match(view.error, /could not find codex/);
	assert.equal(commands.length, 0);
	assert.equal(git(dir, "branch", "--list"), "* main");
});

test("changed HEAD and a missing original CLI still allow checking and switching providers", async t => {
	const { repo, git, load, start, state, view, agents, commands } = await fixture(t);
	await load(repo("personal/editor"));
	state.exit = true;
	await start();
	agents.splice(0, 1);
	git(commands[0].folder, "commit", "-qm", "new", "--allow-empty");
	view.agent = "codex";
	await start(true);
	assert.match(view.error, /HEAD changed/);
	await start();
	assert.match(view.error, /Could not confirm Claude Code/);
	assert.equal(view.pending.warning, undefined);
	assert.equal(commands.length, 1);
	state.exit = false;
	await start(true);
	assert.equal(state.closed, true);
	assert.equal(commands[1].argv[0], "codex");
	assert.equal(commands[1].folder, commands[0].folder);
	assert.equal(commands[1].task, commands[0].task);
});

test("shell after an immediate exit offers a retry in the existing space", async t => {
	const { repo, load, start, commands, view, state } = await fixture(t);
	await load(repo("work/editor"));
	state.exit = true;
	await start();
	assert.deepEqual(commands[0].argv, ["codex", "--no-daemon"]);
	assert.match(view.error, /Could not confirm Codex/);
	assert.equal(state.spaces[0].tabs[0].named, false);
	assert.equal(state.closed, false);
	state.exit = false;
	view.agent = "claude";
	await start();
	assert.equal(commands.length, 1);
	await start(true);
	assert.equal(commands[1].command, "tab.new");
	assert.equal(commands[1].space, "created");
	assert.equal(state.spaces[0].tabs[1].named, false);
	assert.deepEqual(commands[1].argv, ["claude"]);
	assert.equal(commands[1].task, commands[0].task);
	assert.equal(commands[1].folder, commands[0].folder);
	assert.equal(state.closed, true);
});
