// Generated as main.js by scripts/herdr/build.sh. Edit scripts/herdr/main.ts.
import { View, div } from "gpui-kit";
import { Input, InputState, h_flex, v_flex } from "gpui-base";
import { appHome, checking, closeOverlay, exec, focused, home, knownAgents, notify, panes, pickFolder, props, readTextFile, run, shared, spaces, terminals, theme, } from "herdr";
// A retry could create another branch or attach an agent to someone else's checkout.
class CheckoutNeedsReview extends Error {
}
class BaseChanged extends Error {
    bases;
    index;
    constructor(bases, index) {
        super(bases.length ? "Base changed. Review the updated commit and start again." :
            "No checkout with a base commit. Choose another project.");
        this.bases = bases;
        this.index = index;
    }
}
function requireBase(bases, selected) {
    const index = bases.findIndex(b => b.dir === selected.dir);
    if (index < 0 || bases[index].sha !== selected.sha || bases[index].name !== selected.name) {
        throw new BaseChanged(bases, Math.max(0, index));
    }
    return index;
}
function localFolder() {
    const space = spaces().find(s => s.active);
    const focus = focused();
    // A layout block or a peek can show a different machine from the active space.
    if (space?.machine || focus?.terminal?.includes("/") || focus?.shown?.includes("/"))
        return null;
    return focus?.cwd || space?.folder;
}
function foregroundPid(address, agent) {
    if (!address || address.includes("/"))
        return;
    const terminal = terminals().find(t => t.address === address && t.state === "live");
    if (!terminal || (agent && terminal.program?.key !== agent))
        return;
    const pid = terminal.foreground?.pid;
    if (Number.isSafeInteger(pid) && pid > 0)
        return pid;
}
async function processStat(pid) {
    const stat = await readTextFile("/proc/" + pid + "/stat").catch(() => null);
    if (!stat)
        return;
    // Linux fields 3 through 8 follow the parenthesized name, which can contain ")".
    const end = stat.lastIndexOf(") ");
    const [state, parent, group, session, tty, foreground] = stat.slice(end + 2).split(" ");
    if (!foreground || ["Z", "X", "x", "T", "t"].includes(state))
        return;
    return { name: stat.slice(stat.indexOf("(") + 1, end), parent: Number(parent),
        group: Number(group), session, tty, foreground: Number(foreground) };
}
async function processFolder(pid) {
    const result = await exec("readlink", ["-e", "--", "/proc/" + pid + "/cwd"], { cwd: home(), timeout: 5000 });
    if (result.code === 0 && result.stdout.startsWith("/"))
        return result.stdout.replace(/\n$/, "");
}
async function foregroundFolder(pid) {
    // Herdr can report the same foreground snapshot across multiple polls after a CLI exits.
    const stat = await processStat(pid);
    if (stat && stat.group > 0 && stat.group === stat.foreground)
        return processFolder(pid);
}
async function launchProcess(pane, agent, folder) {
    const pid = foregroundPid(pane.terminal, agent);
    if (pid)
        return { pid, shell: undefined };
    // Protected Codex processes can report status while Linux hides their cwd
    // and Herdr omits foreground entirely. Verify the shell's live foreground job.
    if (agent !== "codex" || pane.app !== "codex" || !pane.status ||
        !pane.terminal || pane.terminal.includes("/"))
        return;
    const terminal = terminals().find(t => t.address === pane.terminal && t.state === "live");
    if (!terminal?.reported || terminal.foreground || terminal.program?.key !== agent || terminal.cwd !== folder)
        return;
    const shell = terminal.pid;
    if (!Number.isSafeInteger(shell) || shell <= 0)
        return;
    const parent = await processStat(shell);
    if (!parent || !Number.isSafeInteger(parent.foreground) || parent.foreground <= 0 ||
        parent.foreground === parent.group || !Number(parent.tty))
        return;
    const child = await processStat(parent.foreground);
    if (child?.name !== "codex" || child.parent !== shell || child.session !== parent.session ||
        child.tty !== parent.tty || child.group !== parent.foreground || child.foreground !== child.group)
        return;
    return { pid: parent.foreground, shell };
}
async function terminalFolder(address) {
    const pid = foregroundPid(address);
    const folder = pid && await foregroundFolder(pid);
    if (folder)
        return folder;
    throw new Error("Cannot verify the terminal directory. Choose a folder.");
}
export default class NewTask extends View {
    // GPUI calls init before the first render.
    handle;
    input;
    fallback = Date.now().toString(36);
    options = {};
    agent = "claude";
    project = null;
    trelloRoot = "";
    sourceTerminal;
    error = "";
    base = 0;
    discovery;
    starting = false;
    creating;
    pending;
    review;
    init(_props, cx) {
        this.handle = cx.focus_handle();
        this.input = InputState.new({ placeholder: "Describe the task" });
        this.input.on("change", (_, cx) => {
            if (!this.input.value().trim() || card(this.input.value()))
                this.options.create = false;
            if (this.project && !this.pending)
                this.error = "";
            cx.notify();
        });
        this.input.on("submit", (_, cx) => this.start(cx));
        this.input.focus();
        if (checking())
            return;
        const folder = localFolder();
        const focus = focused();
        if (folder)
            this.load(cx, folder, spaces().find(s => s.active)?.folder, focus?.shown ?? focus?.terminal ?? undefined);
        else
            this.error = "Choose a local project folder.";
        cx.timer.after(120, () => { if (!this.starting && !this.pending)
            this.input.focus(); });
    }
    cancel() {
        if (this.starting)
            return;
        this.discovery?.cancel();
        closeOverlay(props().overlay);
    }
    close() {
        // Herdr can still close the window via mod.open while Git keeps running.
        const folder = this.pending?.folder ?? this.creating;
        if (this.starting && folder)
            notify({
                title: "New Task closed during startup",
                body: "Check " + folder + " and the sidebar before retrying.",
                level: "warning", timeout: 12000,
            });
    }
    load(cx, folder, spaceFolder, terminal) {
        this.discovery = cx.spawn(async (cx) => {
            try {
                const path = terminal ? await terminalFolder(terminal) : folder || await pickFolder({ prompt: "Choose a project folder" });
                if (!path)
                    return;
                this.sourceTerminal = terminal;
                this.project = null;
                this.base = 0;
                this.options = {};
                const project = await projectAt(path);
                this.agent = await defaultAgent(project, spaceFolder);
                this.trelloRoot = project.shared ? (await this.sharedTarget(project)).root : project.common;
                this.project = project;
                this.error = "";
            }
            catch (error) {
                this.error = diagnostic(error);
            }
            finally {
                this.discovery = undefined;
                this.input.focus();
                cx.notify();
            }
        });
    }
    async checkTerminal(selected) {
        if (this.sourceTerminal && await terminalFolder(this.sourceTerminal) !== selected) {
            throw new Error("Terminal directory changed. Choose a folder or reopen New Task.");
        }
    }
    async prepare(project, text) {
        const selected = project.bases[this.base];
        // A subfolder can become a separate repository while the dialog is open.
        const fresh = await projectAt(project.selected);
        if (fresh.shared || fresh.current !== project.current || fresh.common !== project.common || fresh.primary !== project.primary) {
            throw new Error("Repository changed. Choose the folder again.");
        }
        // Recheck aliases discovered by Git on earlier attempts in this dialog.
        for (const alias of project.aliases)
            await reserveAlias(fresh, alias);
        this.project = fresh;
        this.base = requireBase(fresh.bases, selected);
        await this.checkTerminal(project.selected);
        return checkout(fresh, selected, branchName(text, this.fallback), folder => { this.creating = folder; });
    }
    async sharedTarget({ selected, primary, identity }, recheck = false) {
        // Resolve aliases in one call only when no local space matches by name.
        const folders = spaces().filter(s => !s.machine && s.folder).map(s => s.folder);
        const roots = new Map();
        if (folders.length && !folders.includes(selected) && !folders.includes(primary)) {
            const result = await exec("realpath", ["-mz", "--", ...folders], { cwd: home(), timeout: 5000 });
            const paths = result.stdout.split("\0");
            if (result.code !== 0 || paths.length !== folders.length + 1)
                throw new Error("Cannot resolve project folders.");
            folders.forEach((folder, i) => roots.set(folder, paths[i]));
        }
        if (recheck) {
            const location = await projectLocation(selected);
            if (typeof location === "string" || location.primary !== primary || location.identity !== identity) {
                throw new Error("Project folder changed. Choose the folder again.");
            }
            await this.checkTerminal(selected);
        }
        // Prefer the folder's own space. After cd, only reuse a source space containing it.
        const local = spaces().filter(s => !s.machine);
        const exact = local.find(s => s.folder === selected || s.folder === primary)
            ?? local.find(s => roots.get(s.folder) === primary);
        if (exact || !this.sourceTerminal)
            return { target: exact, root: primary };
        const sourceTab = panes().find(p => p.terminal === this.sourceTerminal)?.tab;
        const source = local.find(s => s.tabs.some(tab => tab.id === sourceTab));
        const root = source && roots.get(source.folder);
        if (root && inCheckout(primary, root))
            return { target: source, root };
        return { target: undefined, root: primary };
    }
    async openShared(project, agent, task) {
        const { selected, primary } = project;
        const { target, root } = await this.sharedTarget(project, true);
        if (this.options.create && root !== this.trelloRoot) {
            throw new Error("Trello project changed. Reopen New Task.");
        }
        const launch = { argv: agent.run, ...(task ? { task } : {}) };
        if (target)
            run("tab.new", { ...launch, space: target.id, folder: primary });
        // Keep the picked path for sidebar grouping and future agent defaults.
        else
            run("space.new", { ...launch, machine: "", folder: selected });
    }
    start(cx, resend = false) {
        const project = this.project;
        if (!project || this.buttonDisabled("start"))
            return;
        const text = this.input.value().trim();
        const task = promptFor(text, { ...this.options, create: this.options.create && this.trelloEnabled() }, project.shared);
        this.starting = true;
        this.input.blur();
        this.handle.focus();
        this.error = "";
        cx.notify();
        cx.spawn(async (cx) => {
            try {
                // Checking an existing terminal needs no new executable or shell lookup.
                const previous = resend ? undefined : this.pending?.launchTab;
                const agent = previous?.agent ?? (await knownAgents()).find(a => a.key === this.agent && a.installed);
                if (!agent)
                    throw new Error("Herdr could not find " + this.agent + " on this machine.");
                if (project.shared) {
                    await this.openShared(project, agent, task);
                }
                else {
                    if (!this.pending) {
                        this.pending = { ...await this.prepare(project, text), task };
                        if (this.pending.warning)
                            throw new Error(this.pending.warning);
                    }
                    const action = await verifyLaunch(project, this.pending, !!previous);
                    this.pending.warning = undefined;
                    await openSpace(cx, this.pending, agent, action);
                }
                this.starting = false;
                closeOverlay(props().overlay);
            }
            catch (error) {
                this.creating = undefined;
                if (error instanceof BaseChanged && this.project && !this.project.shared) {
                    this.base = error.index;
                    if (error.bases.length)
                        this.project.bases = error.bases;
                    else
                        this.project = null;
                }
                if (error instanceof CheckoutNeedsReview)
                    this.review = error;
                this.error = diagnostic(error);
                this.starting = false;
                // Creating a space can move keyboard focus to its terminal.
                if (this.pending || this.review)
                    this.handle.focus();
                cx.notify();
                if (!this.pending && !this.review)
                    cx.timer.after(80, () => {
                        if (!this.starting && !this.pending)
                            this.input.focus();
                    });
            }
        });
    }
    trelloEnabled() {
        return !!this.project && shared("new-task.trello:" + this.trelloRoot) === true;
    }
    buttonDisabled(id) {
        if (id === "create" && (!this.input.value().trim() || card(this.input.value())))
            return true;
        return this.starting || (!!this.discovery && id !== "cancel") || (id === "start" && (!this.project || !!this.review));
    }
    button(t, id, label, action, selected = false) {
        const disabled = this.buttonDisabled(id);
        return row().id(id).px(12).h(32).rounded(8)
            .border_1().border_color(selected ? t.solid : t.input).bg(selected ? t.solid : t.raised)
            .text_color(selected ? t.solid_foreground : t.foreground).font_medium()
            .when(disabled, el => el.opacity(0.55))
            .when(!disabled, el => el.cursor_pointer().hover(s => s.opacity(0.85)).on_click((_, cx) => {
            if (this.project && !this.pending)
                this.error = "";
            action(cx);
            cx.notify();
        })).child(label);
    }
    toggle(t, id, label) {
        const selected = !!this.options[id];
        const icon = div().w(12).flex_none().text_center().child(selected ? "✓" : "+");
        return this.button(t, id, row().gap(6).child(icon).child(label), () => { this.options[id] = !selected; }, selected);
    }
    render() {
        // Herdr supplies hex colors but declares its palette values as strings.
        const t = theme();
        const note = (value) => div().text_size(12).text_color(t.dim).child(value);
        const text = this.input.value().trim();
        const proposed = branchName(text, this.fallback);
        const project = this.project;
        const pending = this.pending;
        const bases = project && !project.shared ? project.bases : [];
        const labels = baseLabels(bases);
        const label = this.starting ? "Working…" : this.discovery ? "Loading…"
            : pending?.launchTab ? "Check again" : pending?.warning ? "Launch anyway" : pending ? "Retry launch" : "Start Task";
        const trello = this.trelloEnabled();
        const { hint, preview } = taskLabels(text, this.options, project?.shared, trello);
        const dialog = v_flex().id("new-task").w_full().p(20).gap(14).bg(t.popover).text_color(t.foreground)
            .text_size(13).track_focus(this.handle).on_key_down((e, cx) => {
            if (e.key === "escape") {
                cx.stop_propagation();
                this.cancel();
            }
        })
            .child(row().child(div().flex_1().text_size(18).font_semibold().child("New Task"))
            .when(!this.starting, el => el.child(note("Esc to close"))));
        if (this.review)
            return dialog
                .child(div().text_color(t.blocked).child(this.review.message))
                .child(row().child(div().flex_1().child(note(pending?.launchTab ? "Check the previous launch." : "No agent launched.")))
                .child(this.button(t, "cancel", "Close", () => this.cancel())));
        return dialog
            .when(!pending, el => el.child(row()
            .child(div().flex_1().truncate().child(project?.primary.replace(home(), "~") || "Select a project")
            .tooltip(project?.primary ?? "Choose a project folder"))
            .child(this.button(t, "choose", "Choose folder", cx => this.load(cx)))))
            .child(row().child(note("Agent"))
            .child(this.button(t, "claude", "Claude Code", () => { this.agent = "claude"; }, this.agent === "claude"))
            .child(this.button(t, "codex", "Codex", () => { this.agent = "codex"; }, this.agent === "codex")))
            .when(!!pending, el => el.child(note("Worktree created. Retry uses this same checkout."))
            .child(div().child(pending?.folder ?? "")))
            .when(!pending, el => el
            .child(this.starting
            ? row().h(44).px(12).rounded(8).bg(t.background)
                .child(div().flex_1().truncate().child(preview))
            : Input.new(this.input).h(44).px(12).rounded(8).border_1().border_color(t.accent)
                .bg(t.background).text_color(t.foreground))
            .when(!!project?.shared, el => el
            .child(div().font_medium().child("Shared folder. Changes affect original files."))
            .child(row().h(32).child("Avoid editing the same files in multiple tabs."))
            .child(note("No Git worktree. Close the tab when done.")))
            .when(!project?.shared, el => el
            .child(row().child(note("Branch")).child(div().flex_1().truncate().font_medium()
            .child(project && !project.shared ? availableName(proposed, project) : proposed)))
            .child(row().h(32).child(note("From")).children(bases.map((b, i) => this.button(t, "base-" + i, labels[i], () => { this.base = i; }, this.base === i)
            .tooltip(b.name + " · " + b.sha.slice(0, 8)))))
            .child(note("Committed files only · " + (bases[this.base]?.sha.slice(0, 8) ?? "—"))))
            .child(note("Optional requests for the agent"))
            .child(row().child(this.toggle(t, "install", "Install dependencies")).child(this.toggle(t, "server", "Start dev server"))
            .when(trello, row => row.child(this.toggle(t, "create", "Create Trello card")))))
            .when(!!this.error, el => el.child(div().text_size(12).text_color(t.blocked).child(this.error)))
            .when(!!pending?.launchTab && !this.starting, el => el
            .child(note("Startup may be delayed. Resend only if you confirmed the previous launch failed.")))
            .child(row().pt(4).child(div().flex_1().child(note(pending ? "Closing keeps the worktree" : hint)))
            .child(this.button(t, "cancel", pending ? "Close" : "Cancel", () => this.cancel()))
            .when(!!pending?.launchTab && !pending.warning, el => el
            .child(this.button(t, "resend", "Resend task", cx => this.start(cx, true))))
            .child(this.button(t, "start", label, cx => this.start(cx), !!project && !this.discovery && !this.starting)));
    }
}
const row = () => h_flex().items_center().gap(8);
function baseLabels(bases) {
    const labels = bases.map(({ name }) => {
        const chars = Array.from(name);
        return chars.length <= 18 ? name : chars.slice(0, 6).join("") + "…" + chars.slice(-11).join("");
    });
    // Only the primary and current checkouts are offered, in that order.
    if (labels.length === 2 && labels[0] === labels[1]) {
        return labels.map((label, i) => (i ? "Current" : "Primary") + " …" + Array.from(label).slice(-9).join(""));
    }
    return labels;
}
function diagnostic(error, limit = 170) {
    const message = String(error).replace(/^Error: /, "").trim().split(/\r?\n/).slice(-4).join("\n");
    return message.length <= limit ? message : "…" + message.slice(1 - limit);
}
function requireInitialized(fields, folder) {
    // Git registers HEAD before it finishes populating the index and files.
    if (fields.includes("locked initializing")) {
        throw new CheckoutNeedsReview("Git has not finished initializing " + folder +
            ". Inspect the worktree and its lock before starting another task.");
    }
}
async function checkoutIdentity(folder) {
    // Inodes can be reused. Include birth times and the linked checkout's .git file.
    // Adding files changes the directory's ctime, so keep only the .git file's ctime.
    const result = await exec("stat", ["--printf=%d:%i:%.9W:%.9Z\\n", "--", folder, folder + "/.git"], { cwd: home(), timeout: 5000 }).catch(() => null);
    const [directory, marker] = result?.stdout.split("\n") ?? [];
    if (result?.code !== 0 || !directory || !marker) {
        throw new CheckoutNeedsReview("Cannot identify the checkout at " + folder + ". Inspect it manually.");
    }
    return directory.slice(0, directory.lastIndexOf(":")) + "/" + marker;
}
async function verifyCheckout(project, checkout) {
    const { folder, branch, sha } = checkout;
    // Git searches parent folders. Check the exact checkout root as well as the shared repository.
    const identity = await git(folder, "rev-parse", "--path-format=absolute", "--git-common-dir", "--show-toplevel", "HEAD");
    const initialHead = identity.split("\n").at(-1);
    // A tag named HEAD makes rev-parse --symbolic-full-name ambiguous.
    if (!initialHead || identity !== [project.common, folder, initialHead].join("\n") ||
        await symbolicRef(folder, "HEAD") !== "refs/heads/" + branch) {
        throw new Error("Checkout, repository or branch changed. Open the worktree manually.");
    }
    const entry = (await worktrees(folder)).find(fields => fields[0] === "worktree " + folder);
    if (!entry || worktreeBranch(entry) !== branch)
        throw new Error("Worktree registration changed. Inspect it manually.");
    requireInitialized(entry, folder);
    if (await checkoutIdentity(folder) !== checkout.identity) {
        throw new CheckoutNeedsReview("Checkout replaced at " + folder + ". Inspect it manually before continuing.");
    }
    // A commit can land between rev-parse and the worktree listing.
    const head = worktreeHead(entry);
    if (!head || /^0+$/.test(head))
        throw new Error("Missing checkout commit. Inspect the worktree manually.");
    if (head !== sha) {
        checkout.sha = head;
        checkout.warning = "HEAD changed from " + sha.slice(0, 8) + " to " + head.slice(0, 8) + ". Review the new commit before launching.";
        throw new Error(checkout.warning);
    }
    if (initialHead !== head)
        throw new Error("HEAD changed during verification. Check the worktree and try again.");
}
function inCheckout(cwd, folder) {
    return cwd === folder || !!cwd?.startsWith(folder + "/");
}
function checkoutSpaces(folder) {
    // A tab can start in a different folder from its space, or change directory later.
    const byTab = new Map();
    for (const pane of panes()) {
        if (!pane.terminal)
            continue;
        const group = byTab.get(pane.tab) ?? [];
        group.push(pane);
        byTab.set(pane.tab, group);
    }
    return spaces().flatMap(space => {
        if (space.machine)
            return [];
        const homeSpace = space.folder === folder;
        const terminals = space.tabs.flatMap(tab => byTab.get(tab.id) ?? [])
            .filter(p => homeSpace || inCheckout(p.cwd, folder));
        return homeSpace || terminals.length ? [{ space, terminals }] : [];
    });
}
function localWorkers() {
    // Copy the reported values before awaiting /proc or Git. Herdr may update them in place.
    return terminals().filter(t => t.state === "live" && !t.address.includes("/") && !t.program?.shell)
        .map(t => ({ address: t.address, pid: t.foreground?.pid, cwd: t.foreground?.cwd ?? t.cwd }));
}
async function verifyLaunch(project, checkout, checkOnly) {
    if (checkOnly) {
        await verifyCheckout(project, checkout);
        return "check";
    }
    const probes = new Map();
    let workers = localWorkers();
    const needsProbe = ({ address, pid, cwd }) => {
        const last = probes.get(address);
        return Number.isSafeInteger(pid) && pid > 0 && (!last || last.pid !== pid || last.cwd !== cwd);
    };
    // Recheck new or changed workers once. Never launch from an unstable snapshot.
    for (let pass = 0; pass < 2; pass++) {
        for (const { address, pid, cwd } of workers.filter(needsProbe)) {
            // A stopped worker can resume in this checkout, so it still blocks a launch.
            const folder = await processFolder(pid).catch(() => undefined);
            probes.set(address, { pid, cwd, folder });
        }
        await verifyCheckout(project, checkout);
        workers = localWorkers();
        if (workers.some(needsProbe))
            continue;
        for (const { address, pid, cwd } of workers) {
            const probe = probes.get(address);
            const folder = probe && probe.pid === pid ? probe.folder : undefined;
            if (inCheckout(folder ?? cwd, checkout.folder))
                return "busy";
        }
        return "launch";
    }
    throw new Error("Local terminals changed during verification. Check them before retrying.");
}
async function openSpace(cx, pending, agent, action) {
    const { folder, task } = pending;
    // Read the current layout after the asynchronous probes in case the original launch appeared.
    const existing = checkoutSpaces(folder);
    const launch = { folder, argv: agent.run, ...(task ? { task } : {}) };
    // run() returns no tab ID. Mark this attempt until Herdr confirms its terminal.
    const running = ({ space, terminals }) => {
        const attempt = pending.launchTab;
        if (attempt?.agent.key !== agent.key)
            return;
        if (!attempt.target) {
            const tab = space.tabs.find(t => t.name === attempt.marker);
            if (!tab)
                return;
            // Bind before the CLI starts, even if Herdr still reports a shell.
            const candidates = terminals.filter(p => p.tab === tab.id);
            if (candidates.length !== 1 || !candidates[0].terminal)
                return;
            attempt.target = { tab: tab.id, terminal: candidates[0].terminal };
            // Restore Herdr's live title so a failed launch shows the shell again.
            run("tab.rename", { id: tab.id, name: "" });
        }
        const { tab, terminal } = attempt.target;
        return terminals.find(p => p.tab === tab && p.terminal === terminal && p.cwd === folder && p.program.key === agent.key);
    };
    const busy = ({ terminals }) => !terminals.length || terminals.some(p => !p.program.shell);
    const busyMessage = "This space may still be busy. Check it before retrying.";
    const previousLaunch = pending.launchTab;
    // Check again can safely wait through a startup wrapper. Only a new launch needs an idle shell.
    if (!existing.some(running) && action !== "check") {
        if (existing.some(busy))
            throw new Error(busyMessage);
        if (action === "busy") {
            throw new Error("A local terminal may still be busy in this checkout. Check it before retrying.");
        }
        const marker = agent.name + " · " + Date.now().toString(36);
        pending.launchTab = { agent, marker };
        // Herdr keeps the interactive shell after a failed launch. Leave it intact.
        const target = existing.find(({ space }) => space.folder === folder);
        if (target)
            run("tab.new", { ...launch, space: target.space.id, name: marker });
        else
            run("space.new", { ...launch, machine: "", tab: marker });
    }
    // A protected Codex process may be visible by name for seconds before its first
    // status report. Only extend startup for that exact tab, terminal and checkout.
    const requiredSamples = 4;
    const initialPolls = 20; // 3 seconds
    let startupPolls = initialPolls;
    let samples = 0;
    let lastPid;
    // Reserve the remaining samples even when the first one arrives on the last poll.
    for (let poll = 1; poll <= startupPolls + requiredSamples - 1; poll++) {
        await cx.sleep(150);
        const active = checkoutSpaces(folder).map(running).find(Boolean);
        const job = active && await launchProcess(active, agent.key, folder);
        if (!job && poll >= initialPolls) {
            if (!active || agent.key !== "codex")
                break;
            // A pane can still show Codex after its terminal exits or returns to the shell.
            const terminal = terminals().find(t => t.address === active.terminal);
            if (terminal?.state !== "live" || terminal.program?.shell)
                break;
            if (poll === initialPolls && !active.status)
                startupPolls = 60; // 9 seconds total
            if (poll >= startupPolls)
                break;
        }
        const pid = job?.pid;
        samples = pid && pid === lastPid ? samples + 1 : 1;
        lastPid = pid;
        if (active && job && samples >= requiredSamples) {
            // A readable agent directory always takes precedence over its shell's directory.
            const cwd = await processFolder(job.pid) ?? (job.shell && await processFolder(job.shell));
            if (cwd !== folder)
                continue;
            const live = await processStat(job.pid);
            if (!live || live.group <= 0 || live.group !== live.foreground)
                continue;
            if (previousLaunch === pending.launchTab)
                run("pane.focus", { pane: active.pane });
            return;
        }
    }
    const remaining = checkoutSpaces(folder);
    if (!remaining.length)
        throw new Error("Herdr did not confirm the new space. Check the sidebar before retrying.");
    if (previousLaunch === pending.launchTab && remaining.some(busy))
        throw new Error(busyMessage);
    throw new Error("Could not confirm " + agent.name + " is running. Check the terminal before retrying.");
}
// Use the visible card slug when present. Short links need no API lookup.
function card(text) {
    return /^https:\/\/(?:www\.)?trello\.com\/c\/([a-z0-9]+)(?:\/([^\s?#]*))?(?:[?#]\S*)?$/i.exec(text.trim());
}
function branchName(text, fallback) {
    const match = card(text);
    const title = match ? (match[2] || "").replace(/^\d+-/, "") : text;
    const slug = title.toLowerCase().replace(/ł/g, "l").normalize("NFKD")
        .replace(/[\u0300-\u036f]/g, "").replace(/[^a-z0-9]+/g, "-")
        .slice(0, 52).replace(/^-+|-+$/g, "");
    if (match)
        return "task/" + (slug ? slug + "-" : "") + match[1];
    if (!slug)
        return "task/" + fallback;
    const type = /^(fix|bug|repair|resolve|napraw)-|\b(crash|crashes|broken|bug|error|fails|loses)\b/.test(slug) ? "fix"
        : /^(add|build|create|implement|enable|dodaj)-/.test(slug) ? "feat"
            : /^(refactor|docs|test|chore|research)-/.test(slug) ? slug.split("-")[0] : "task";
    return type + "/" + slug.replace(/^(fix|bug|add|refactor|docs|test|chore|research)-/, "");
}
function promptFor(text, options, shared = false) {
    const link = card(text);
    const create = options.create && text.trim() && !link;
    const parts = [];
    if (link)
        parts.push("Read this Trello card through MCP and implement it. If inaccessible, stop and ask. " + text);
    else if (text)
        parts.push("Task\n" + text);
    if (options.install)
        parts.push("Install project dependencies following the " + (shared ? "project" : "repository") + " instructions, keeping lockfiles unchanged.");
    if (options.server)
        parts.push("Start the development server on available ports without stopping other tasks.");
    if (create)
        parts.push("Check Trello for an existing task first. If none matches, create one following project rules.");
    if (!parts.some(Boolean))
        return "";
    if (!create)
        parts.push("Do not write to Trello.");
    parts.push((shared ? "Work in this shared folder only. Preserve unrelated edits. Do not initialize Git."
        : "Work in this checkout only.") + " Verify your changes. No commits, pushes or PRs without approval.");
    return parts.filter(Boolean).join("\n");
}
function taskLabels(text, options, shared = false, trello = false) {
    if (text)
        return { hint: shared ? "New tab in the shared folder" : "One new worktree and space", preview: text };
    if (promptFor(text, options))
        return { hint: "Agent will receive the selected requests", preview: "Selected requests only" };
    return { hint: trello ? "Paste a Trello card URL or leave blank for chat" : "Leave blank for an interactive session", preview: "Interactive session" };
}
async function git(cwd, ...args) {
    const result = await exec("git", args, { cwd, timeout: 10000 });
    if (result.code !== 0)
        throw new Error(result.stderr.trim() || "Git could not open this repository.");
    return result.stdout.replace(/\n$/, "");
}
async function symbolicRef(cwd, ref) {
    const result = await exec("git", ["symbolic-ref", "--quiet", "--no-recurse", ref], { cwd, timeout: 10000 });
    if (result.code === 1)
        return null;
    if (result.code !== 0)
        throw new Error(result.stderr.trim() || "Cannot inspect " + ref);
    return result.stdout.replace(/\n$/, "");
}
function worktreeHead(fields) {
    return fields.find(field => field.startsWith("HEAD "))?.slice(5);
}
function worktreeBranch(fields) {
    const prefix = "branch refs/heads/";
    return fields.find(f => f.startsWith(prefix))?.slice(prefix.length);
}
function reserveBranch(branches, ref, remote = false) {
    (remote ? branches.remote : branches.local).add(ref);
    for (let i = ref.indexOf("/"); i !== -1; i = ref.indexOf("/", i + 1)) {
        branches.prefixes.add(ref.slice(0, i));
    }
}
function reserveWorktrees(project, entries) {
    for (const fields of entries) {
        // A registered path stays reserved even if the checkout is temporarily missing.
        project.folders.add(fields[0].slice("worktree ".length));
        // Unborn branches have a symbolic HEAD but no ref for for-each-ref to list.
        const branch = worktreeBranch(fields);
        if (branch)
            reserveBranch(project.branches, branch);
    }
    // A space can outlive its checkout. Keep its folder reserved until it closes.
    for (const space of spaces())
        if (!space.machine)
            project.folders.add(space.folder);
}
function fullRef(ref) {
    if (ref.startsWith("refs/"))
        return ref;
    return /^(heads|tags|remotes)\//.test(ref) ? "refs/" + ref : "refs/heads/" + ref;
}
// Git refspecs allow one wildcard, including in the middle of a component.
function refPattern(pattern) {
    const [prefix, suffix] = pattern.split("*");
    return (ref) => {
        if (suffix === undefined)
            return ref === prefix ? "" : undefined;
        if (!ref.startsWith(prefix) || !ref.endsWith(suffix) || ref.length < prefix.length + suffix.length)
            return undefined;
        return ref.slice(prefix.length, ref.length - suffix.length);
    };
}
async function fetchMappings(cwd) {
    const result = await exec("git", ["config", "-z", "--get-regexp", "^remote\\..*\\.fetch$"], { cwd, timeout: 10000 });
    // No fetch configuration is normal in a repository without remotes.
    if (result.code !== 0 && (result.code !== 1 || result.stderr)) {
        throw new Error(result.stderr.trim() || "Cannot inspect fetch mappings.");
    }
    const roots = new Set(["refs/heads", "refs/remotes"]);
    const mappings = [];
    const exclusions = new Map();
    for (const record of result.stdout.split("\0")) {
        const separator = record.indexOf("\n");
        if (separator < 0)
            continue;
        const key = record.slice(0, separator);
        const spec = record.slice(separator + 1);
        // Exclusions and fetches without a destination do not create tracking refs.
        if (spec.startsWith("^")) {
            // Git matches exclusions against full source refs, in any configuration order.
            const patterns = exclusions.get(key) ?? [];
            patterns.push(refPattern(spec.slice(1)));
            exclusions.set(key, patterns);
            continue;
        }
        const match = /^\+?([^:]+):(.+)$/.exec(spec);
        if (!match)
            continue;
        const source = fullRef(match[1]);
        const destination = fullRef(match[2]);
        // Include custom namespaces without scanning unrelated tags.
        roots.add(/^refs\/[^/*]+(?=\/|$)/.exec(destination)?.[0] ?? "refs");
        mappings.push({ key, source, matchRef: refPattern(destination) });
    }
    return { roots, mappings, exclusions };
}
async function branchesAt(cwd, branches = { local: new Set(), remote: new Set(), prefixes: new Set() }) {
    const { roots, mappings, exclusions } = await fetchMappings(cwd);
    const names = await git(cwd, "for-each-ref", "--format=%(refname)", ...roots);
    let remotes;
    for (const ref of names.split("\n")) {
        if (ref.startsWith("refs/heads/"))
            reserveBranch(branches, ref.slice("refs/heads/".length));
        // Reverse every matching fetch refspec, including overlapping remotes.
        let mapped = false;
        for (const { key, source, matchRef } of mappings) {
            const capture = matchRef(ref);
            if (capture === undefined)
                continue;
            // A mapped but excluded source must not fall through to the remote-name guess.
            mapped = true;
            const upstream = source.replace("*", () => capture);
            if (exclusions.get(key)?.some(matches => matches(upstream) !== undefined))
                continue;
            if (upstream.startsWith("refs/heads/"))
                reserveBranch(branches, upstream.slice("refs/heads/".length), true);
        }
        if (mapped || !ref.startsWith("refs/remotes/"))
            continue;
        // Unmapped refs can remain after a remote or its fetch configuration changes.
        remotes ??= new Set((await git(cwd, "remote")).split("\n"));
        const tracking = ref.slice("refs/remotes/".length);
        // A fetched ref can match both "origin" and "origin/fix". Reserve both interpretations.
        const first = tracking.indexOf("/");
        let matched = false;
        for (let i = first; i > 0; i = tracking.indexOf("/", i + 1)) {
            if (!remotes.has(tracking.slice(0, i)))
                continue;
            reserveBranch(branches, tracking.slice(i + 1), true);
            matched = true;
        }
        if (!matched && first > 0)
            reserveBranch(branches, tracking.slice(first + 1), true);
    }
    return branches;
}
async function worktrees(cwd) {
    const list = await git(cwd, "worktree", "list", "--porcelain", "-z");
    return list.split("\0\0").filter(Boolean).map(record => record.split("\0"));
}
async function repositoryAt(current) {
    const common = await git(current, "rev-parse", "--path-format=absolute", "--git-common-dir");
    // Read each checkout's branch and commit together, including detached HEADs.
    const entries = await worktrees(current);
    // Submodules record core.worktree. With --separate-git-dir, only the primary
    // checkout knows its path, so keep Git's listed path as the stable project key.
    let projectKey = entries[0][0].slice("worktree ".length);
    if (projectKey === common && !entries[0].includes("bare") &&
        await git(common, "config", "--default", "", "--get", "core.worktree")) {
        projectKey = await git(common, "rev-parse", "--show-toplevel");
    }
    let primary = projectKey;
    if (primary !== current && !entries.some(entry => entry[0] === "worktree " + current) &&
        await git(current, "rev-parse", "--absolute-git-dir") === common) {
        primary = current;
    }
    entries[0][0] = "worktree " + primary;
    return { primary, common, entries, projectKey };
}
async function defaultAgent(project, spaceFolder) {
    const { selected } = project;
    let primary = project.primary;
    let selectedPrimary = project.shared || project.current === primary;
    // A submodule's primary checkout may itself live in a linked worktree.
    // Follow only Git-recognized superprojects, leaving the task in its own repository.
    const seen = new Set();
    while (!project.shared && !seen.has(primary)) {
        seen.add(primary);
        const parent = await git(primary, "rev-parse", "--show-superproject-working-tree");
        if (!parent)
            break;
        primary = (await repositoryAt(parent)).primary;
        if (parent !== primary)
            selectedPrimary = false;
    }
    const work = home() + "/work";
    const resolvedWork = await physicalPath(work, "~/work");
    if (inCheckout(primary, resolvedWork))
        return "codex";
    if (!selectedPrimary)
        return "claude";
    // Git resolves project symlinks. Keep the path chosen in the picker or space
    // for provider selection only. A terminal can cd away from its space.
    const underWork = (path) => !path.split("/").includes("..") &&
        (inCheckout(path, work) || inCheckout(path, resolvedWork));
    if (underWork(selected))
        return "codex";
    if (spaceFolder && underWork(spaceFolder)) {
        const root = await physicalPath(spaceFolder, "space folder");
        if (inCheckout(await physicalPath(selected, "focused folder"), root))
            return "codex";
    }
    return "claude";
}
function checkoutBases(primary, current, entries) {
    const bases = [];
    for (const dir of new Set([primary, current])) {
        // Git lists the primary first, even when it reports the metadata path instead.
        const fields = dir === primary ? entries[0] : entries.find(entry => entry[0] === "worktree " + dir);
        if (fields?.includes("bare"))
            continue;
        const sha = fields && worktreeHead(fields);
        if (!fields || !sha)
            throw new Error("Missing base commit in " + dir);
        if (/^0+$/.test(sha))
            continue;
        bases.push({ dir, sha, name: worktreeBranch(fields) ?? "Detached HEAD" });
    }
    return bases;
}
async function projectLocation(folder) {
    // Only Git's explicit "no repository" result permits edits outside a worktree.
    const result = await exec("env", ["LC_ALL=C", "git", "rev-parse", "--show-toplevel"], { cwd: folder, timeout: 10000 });
    if (result.code === 0)
        return result.stdout.replace(/\n$/, "");
    const message = result.stderr.trim();
    const outsideGit = message === "fatal: not a git repository (or any of the parent directories): .git"
        || message.startsWith("fatal: not a git repository (or any parent up to mount point ");
    if (result.code !== 128 || !outsideGit) {
        throw new Error(message || "Git could not inspect the project folder.");
    }
    // Git can also ignore a damaged .git directory in this folder or a parent.
    const primary = await physicalPath(folder, "project folder") || "/";
    for (let dir = primary; dir; dir = dir.slice(0, dir.lastIndexOf("/"))) {
        const marker = dir + "/.git";
        const check = await exec("test", ["-e", marker, "-o", "-L", marker], { cwd: folder, timeout: 5000 });
        if (check.code !== 1)
            throw new Error("Cannot verify repository at " + dir + ". Check its .git entry.");
    }
    // Device, inode and birth time stay stable when another tab edits files.
    const id = await exec("stat", ["--printf=%d:%i:%.9W", "."], { cwd: folder, timeout: 5000 });
    if (id.code !== 0 || !id.stdout)
        throw new Error("Cannot identify the shared folder.");
    return { shared: true, selected: folder, primary, identity: id.stdout };
}
async function projectAt(folder) {
    const current = await projectLocation(folder);
    if (typeof current !== "string")
        return current;
    const { primary, common, entries, projectKey } = await repositoryAt(current);
    const bases = checkoutBases(primary, current, entries);
    if (!bases.length)
        throw new BaseChanged(bases, 0);
    const root = await worktreeRoot();
    const parent = root + "/" + projectDirectory(projectKey);
    const project = { selected: folder, primary, current, common, parent, folders: new Set(), aliases: new Set(), bases, branches: await branchesAt(current) };
    reserveWorktrees(project, entries);
    return project;
}
async function worktreeRoot() {
    // The native worktree mod owns this preference. settings() only exposes app settings.
    const raw = await readTextFile(appHome() + "/settings.json");
    const directory = raw === null ? undefined : JSON.parse(raw)?.worktrees?.directory;
    const path = directory ?? "~/.herdr/worktrees";
    if (typeof path !== "string" || !/^(?:~(?:\/|$)|\/)/.test(path)) {
        throw new Error("Set worktrees.directory to an absolute path or a path under ~.");
    }
    return physicalPath(path.replace(/^~(?=\/|$)/, home()), "worktrees.directory");
}
// Match Git's physical paths even when a configured directory is a symlink.
async function physicalPath(path, label) {
    const result = await exec("realpath", ["-m", "--", path], { cwd: home(), timeout: 5000 });
    if (result.code !== 0)
        throw new Error("Cannot resolve " + label + ".");
    return result.stdout.replace(/\n$/, "").replace(/\/+$/, "");
}
function projectDirectory(primary) {
    // A stable path suffix keeps same-named repositories separate across linked worktrees.
    let hash = 2166136261;
    for (let i = 0; i < primary.length; i++)
        hash = Math.imul(hash ^ primary.charCodeAt(i), 16777619);
    return primary.slice(primary.lastIndexOf("/") + 1) + "-" + (hash >>> 0).toString(16).padStart(8, "0");
}
function folderFor(project, branch) {
    return project.parent + "/" + branch.replaceAll("/", "-");
}
function availableName(proposed, project) {
    // A branch named "fix" blocks "fix/login". "fix/login/sub" also blocks "fix/login".
    const { local, remote, prefixes } = project.branches;
    const taken = (name) => local.has(name) || remote.has(name);
    const prefix = proposed.split("/")[0];
    const stem = taken(prefix) ? proposed.replace("/", "-") : proposed;
    let name = stem;
    for (let i = 2; taken(name) || prefixes.has(name) || project.folders.has(folderFor(project, name)); i++) {
        name = stem + "-" + i;
    }
    return name;
}
async function reserveAlias(project, name) {
    if (!await symbolicRef(project.current, "refs/heads/" + name))
        return false;
    project.aliases.add(name);
    reserveBranch(project.branches, name);
    return true;
}
async function confirmedConflict(project, branch, line) {
    const ref = "refs/heads/" + branch;
    const lock = "fatal: cannot lock ref '" + ref + "': ";
    if (line === "fatal: a branch named '" + branch + "' already exists" || line === lock + "reference already exists") {
        return project.branches.local.has(branch);
    }
    // A lock failure only justifies a retry when Git identifies a conflicting local ref.
    const prefix = lock + "'refs/heads/";
    const suffix = "' exists; cannot create '" + ref + "'";
    if (!line.startsWith(prefix) || !line.endsWith(suffix))
        return false;
    const blocker = line.slice(prefix.length, -suffix.length);
    if (!blocker.startsWith(branch + "/") && !branch.startsWith(blocker + "/"))
        return false;
    return project.branches.local.has(blocker) || await reserveAlias(project, blocker);
}
async function refreshWorktrees(project, base) {
    const entries = await worktrees(project.current);
    reserveWorktrees(project, entries);
    requireBase(checkoutBases(project.primary, project.current, entries), base);
}
async function occupiedPath(project, folder) {
    const result = await exec("test", ["-e", folder, "-o", "-L", folder], { cwd: project.current, timeout: 5000 });
    if (result.code === 1)
        return false;
    if (result.code !== 0)
        throw new Error("Cannot check worktree path: " + folder);
    project.folders.add(folder);
    return true;
}
async function emptyDirectoryId(cwd, folder) {
    // GNU find checks only the leaf, without following symlinks. Compare device, inode and change time.
    const result = await exec("find", [folder, "-maxdepth", "0", "-type", "d", "-empty", "-printf", "%D:%i:%C@"], { cwd, timeout: 5000 });
    if (result.code !== 0)
        throw new Error(result.stderr.trim() || "Cannot inspect " + folder);
    return result.stdout;
}
async function releaseReservation(project, folder, identity) {
    // Leave changed, occupied or unverifiable paths alone. Preserve the original Git error.
    if (project.folders.has(folder))
        return;
    const cwd = project.current;
    if (await emptyDirectoryId(cwd, folder).catch(() => null) !== identity)
        return;
    await exec("rmdir", ["--", folder], { cwd, timeout: 5000 }).catch(() => null);
}
async function checkout(project, base, proposed, onAdd) {
    const options = { cwd: project.current, timeout: 5000 };
    const parent = await exec("mkdir", ["-p", "--", project.parent], options);
    if (parent.code !== 0)
        throw new Error(parent.stderr.trim() || "Cannot create " + project.parent);
    const usable = await exec("test", ["!", "-L", project.parent, "-a", "-w", project.parent, "-a", "-x", project.parent], options);
    if (usable.code !== 0)
        throw new Error("Choose a writable worktree directory without a symlink at " + project.parent);
    let attempts = 0;
    while (attempts < 3) {
        const branch = availableName(proposed, project);
        const folder = folderFor(project, branch);
        // Git can create the branch before rejecting a directory outside its worktree list.
        if (await occupiedPath(project, folder))
            continue;
        // Git can create a ref before rejecting a reserved branch or checkout path.
        await refreshWorktrees(project, base);
        if (availableName(proposed, project) !== branch)
            continue;
        // A background fetch may have updated local tracking refs during path checks.
        await branchesAt(project.current, project.branches);
        if (availableName(proposed, project) !== branch)
            continue;
        // Git accepts an existing empty directory. Claim the leaf exclusively before creating a branch.
        const reservation = await exec("mkdir", ["--", folder], options);
        if (reservation.code !== 0) {
            if (await occupiedPath(project, folder))
                continue;
            throw new Error(reservation.stderr.trim() || "Cannot reserve " + folder);
        }
        onAdd?.(folder);
        const identity = await emptyDirectoryId(project.current, folder);
        if (!identity) {
            project.folders.add(folder);
            continue;
        }
        let ready = false;
        try {
            // A concurrent checkout can claim an unborn branch during the ref scan.
            await refreshWorktrees(project, base);
            // for-each-ref omits dangling aliases. Git would follow one and create its target branch.
            for (const name of new Set([branch.split("/")[0], branch]))
                await reserveAlias(project, name);
            if (await emptyDirectoryId(project.current, folder) !== identity)
                project.folders.add(folder);
            ready = availableName(proposed, project) === branch;
        }
        finally {
            if (!ready)
                await releaseReservation(project, folder, identity);
        }
        if (!ready)
            continue;
        // Never reuse an existing branch or reset a checkout. Pin the displayed commit.
        attempts++;
        const result = await exec("env", ["LC_ALL=C", "git", "worktree", "add", "-b", branch, folder, base.sha], { cwd: project.current, timeout: 120000 })
            .catch(error => ({ code: -1, stderr: String(error) }));
        const created = async (warning) => {
            const checkoutId = await checkoutIdentity(folder);
            // Git should have populated the directory reserved above.
            if (!checkoutId.startsWith(identity.slice(0, identity.lastIndexOf(":") + 1))) {
                throw new CheckoutNeedsReview("Checkout replaced during creation at " + folder + ". Inspect it manually.");
            }
            return { branch, folder, sha: base.sha, identity: checkoutId, warning };
        };
        if (result.code === 0)
            return created();
        // A post-checkout hook can fail after Git has registered the new worktree.
        const detail = result.stderr.trim() || "Git could not create the worktree.";
        const inspectionFailed = (error) => {
            throw new CheckoutNeedsReview("Could not verify branch " + branch + " at " + folder +
                ". Inspect the branch and worktree before retrying.\n" + diagnostic(detail) + "\n" + diagnostic(error));
        };
        const entries = await worktrees(project.current).catch(inspectionFailed);
        const entry = entries.find(fields => fields[0] === "worktree " + folder);
        const lines = detail.split("\n");
        if (entry) {
            requireInitialized(entry, folder);
            // A hook can print the same conflict as a competing worktree add.
            const conflict = lines.some(line => line === "fatal: a branch named '" + branch + "' already exists" ||
                line.startsWith("fatal: cannot lock ref 'refs/heads/" + branch + "':"));
            if (conflict || !entry.includes("branch refs/heads/" + branch)) {
                throw new CheckoutNeedsReview("Git registered a worktree at " + folder +
                    ". Check its branch and owner before continuing.\n" + diagnostic(detail));
            }
            const warning = "Git reported an error after checkout. Inspect before launching. " + diagnostic(detail, 105);
            return created(warning);
        }
        // Keep names ruled out on earlier attempts, including aliases omitted by for-each-ref.
        reserveWorktrees(project, entries);
        await releaseReservation(project, folder, identity);
        await branchesAt(project.current, project.branches).catch(inspectionFailed);
        // Git filters may print a nested branch error alongside a checkout failure.
        // Only retry a single conflict, optionally preceded by Git's progress line.
        if (lines[0] === "Preparing worktree (new branch '" + branch + "')")
            lines.shift();
        if (lines.length !== 1 || !await confirmedConflict(project, branch, lines[0]).catch(inspectionFailed)) {
            // A failed checkout filter can leave a branch without a worktree.
            if (project.branches.local.has(branch)) {
                throw new CheckoutNeedsReview("Branch " + branch + " exists, but checkout failed. " +
                    "Inspect the branch before starting another task.\n" + diagnostic(detail));
            }
            throw new Error(detail);
        }
        if (availableName(proposed, project) === branch)
            throw new Error(detail);
    }
    throw new Error("Multiple checkout conflicts. Review the new branch and try again.");
}
