// Generated as main.js by scripts/herdr/build.sh.
import { View, div } from "gpui-kit";
import { h_flex, v_flex } from "gpui-base";
import { appHome, checking, closeOverlay, exec, notify, panes, props, run, spaces, terminals, theme } from "herdr";
function ignoredPreview({ count, dependencies, builds, truncated, examples }, t) {
    const other = count - dependencies - builds;
    const format = (n) => String(n).replace(/\B(?=(\d{3})+(?!\d))/g, ",");
    const groups = [
        dependencies && format(dependencies) + " in node_modules",
        builds && format(builds) + " in dist",
        other && format(other) + (dependencies || builds ? " other" : "") + (other === 1 ? " file" : " files"),
    ].filter(Boolean);
    const hint = truncated ? " Showing " + examples.length + " examples."
        : examples.length > 4 ? " Scroll to review." : "";
    return v_flex().flex_1().min_h(0).pt(4).gap(6)
        .child(div().font_medium().child("Ignored files · " + groups.join(" · ")))
        .child(div().text_size(12).child("Back up any files you need. Git cannot restore ignored files." + hint))
        .when(!!examples.length, el => el.child(v_flex().id("ignored").h(80).px(10).rounded(6).bg(t.raised)
        .overflow_y_scrollbar().mode("always")
        .children(examples.map(name => div().flex_none().h(20).line_height("20px")
        .text_size(12).truncate().text_ellipsis_middle().child(name).tooltip(name)))));
}
function target(id) {
    const space = spaces().find(s => s.id === id);
    if (!space?.folder || space.machine)
        throw new Error("Select a local task space.");
    const folder = space.folder;
    const tabs = space.tabs.map(t => t.id);
    const live = terminals().filter(t => t.state === "live" && !t.address.includes("/"));
    const inside = (cwd) => cwd === folder || cwd?.startsWith(folder + "/");
    const owners = {};
    for (const pane of panes()) {
        if (!tabs.includes(pane.tab) || !pane.terminal)
            continue;
        const terminal = live.find(t => t.address === pane.terminal);
        if (!terminal || !Number.isSafeInteger(terminal.pid) || terminal.pid <= 0 ||
            !inside(pane.cwd) || !inside(terminal.foreground?.cwd ?? terminal.cwd)) {
            throw new Error("A terminal cannot be verified in this worktree. Check its tabs.");
        }
        owners[pane.terminal] = terminal.pid;
    }
    checkExclusive(folder, id, owners);
    return { id, folder, tabs, owners };
}
function checkExclusive(folder, id, owners) {
    const inside = (cwd) => cwd === folder || cwd?.startsWith(folder + "/");
    if (spaces().some(s => s.id !== id && !s.machine && inside(s.folder)) ||
        terminals().some(t => t.state === "live" && !t.address.includes("/") && !owners[t.address] &&
            (inside(t.cwd) || inside(t.foreground?.cwd)))) {
        throw new Error("Another space or terminal uses this worktree. Close it first.");
    }
}
async function helper(folder, request) {
    const base = appHome();
    const r = await exec("/usr/bin/python3", ["-I", base + "/mods/finish-task/cleanup.py",
        base, folder, JSON.stringify(request)], { timeout: 180000 });
    if (r.code !== 0)
        throw new Error(r.stderr.trim() || "Could not verify task cleanup.");
    return JSON.parse(r.stdout);
}
export default class FinishTask extends View {
    focus;
    selected;
    plan;
    ack = false;
    busy = false;
    error = "";
    warning = "";
    init(_props, cx) {
        this.focus = cx.focus_handle();
        this.focus.focus();
        if (checking())
            return;
        cx.spawn(async (cx) => {
            try {
                this.selected = target(props().space);
                this.plan = await helper(this.selected.folder, { action: "preview" });
            }
            catch (error) {
                this.error = String(error);
            }
            cx.notify();
        });
    }
    finish(cx) {
        const plan = this.plan, selected = this.selected;
        if (!plan || !selected || this.busy || this.error || this.warning || (plan.count && !this.ack))
            return;
        this.busy = true;
        cx.notify();
        cx.spawn(async (cx) => {
            let closed = false;
            try {
                const unchanged = () => {
                    if (JSON.stringify(target(selected.id)) !== JSON.stringify(selected)) {
                        throw new Error("Task terminals changed. Reopen Finish task.");
                    }
                };
                unchanged();
                const args = { token: plan.token, ack: this.ack };
                await helper(selected.folder, { ...args, action: "prepare" });
                unchanged();
                run("space.close", { id: selected.id, confirmed: true });
                closed = true;
                const deadline = Date.now() + 10000;
                while (spaces().some(s => s.id === selected.id) ||
                    terminals().some(t => t.state === "live" && selected.owners[t.address])) {
                    if (Date.now() >= deadline)
                        throw new Error("The space is still closing. Worktree kept.");
                    await cx.sleep(100);
                }
                checkExclusive(selected.folder, "", {});
                const result = await helper(selected.folder, { ...args, action: "finish" });
                if (typeof result !== "string") {
                    this.warning = result.warning;
                    this.busy = false;
                    cx.notify();
                    return;
                }
                notify({ title: "Task finished", body: result });
                closeOverlay(props().overlay);
            }
            catch (error) {
                this.busy = false;
                this.error = String(error) + (closed ? " Check git worktree list before reopening the task." : "");
                cx.notify();
            }
        });
    }
    render() {
        const t = theme();
        const plan = this.plan;
        const details = this.warning || this.error;
        const close = () => { if (!this.busy)
            closeOverlay(props().overlay); };
        const button = (id, label, action, enabled) => h_flex().id(id).px(12).h(32).rounded(8).items_center().bg(id === "finish" ? t.solid : t.raised)
            .text_color(id === "finish" ? t.solid_foreground : t.foreground).child(label)
            .when(!enabled, el => el.opacity(0.5))
            .when(enabled, el => el.cursor_pointer().hover(s => s.opacity(0.85)).on_click((_, cx) => action(cx)));
        return v_flex().size_full().p(20).gap(6).text_size(13).text_color(t.foreground).bg(t.popover)
            .track_focus(this.focus).on_key_down((e, cx) => {
            if (e.key === "escape") {
                cx.stop_propagation();
                close();
            }
        })
            .child(div().text_size(18).font_medium().child(this.warning ? "Cleanup needs attention" : "Finish task?"))
            .child(div().font_medium().child(plan ? plan.branch ?? "Detached commit " + plan.head.slice(0, 8)
            : this.error ? "Cleanup blocked" : "Checking worktree…"))
            .when(!!this.selected, el => el.child(div().text_size(12).line_height("20px").h(20).flex_none()
            .text_color(t.muted).truncate().text_ellipsis_middle()
            .child(this.selected.folder).tooltip(this.selected.folder)))
            .child(details ? div().flex_1().min_h(0).overflow_y_scrollbar()
            .text_color(this.warning ? t.working : t.blocked).child(details)
            : !plan ? div().flex_1() : v_flex().flex_1().min_h(0).gap(6)
                .child(div().child("Stop agents and servers first. This closes task tabs and removes this worktree."))
                .child(div().child(!plan.branch ? "Already on " + plan.base + ". Keep all branches."
                : plan.base ? "Delete local branch only if merged into " + plan.base + " and Git allows it."
                    : "Keep local branch."))
                .when(!!plan.count, el => el
                .child(ignoredPreview(plan, t))
                .child(h_flex().flex_none().child(button("ack", (this.ack ? "☑ " : "☐ ") + "Delete all ignored files in this worktree", cx => {
                this.ack = !this.ack;
                cx.notify();
            }, !this.busy)))))
            .child(h_flex().gap(8).justify_end()
            .when(!!details, el => el.child(button("copy", "Copy details", cx => cx.write_to_clipboard(details), true)))
            .child(button("cancel", details ? "Close" : "Cancel", close, !this.busy))
            .when(!details, el => el.child(button("finish", this.busy ? "Finishing…" : "Finish task", cx => this.finish(cx), !!plan && !this.busy && (!plan.count || this.ack)))));
    }
}
