// Generated as main.js by scripts/herdr/build.sh.
import { View, div } from "gpui-kit";
import { h_flex } from "gpui-base";
import { checking, closeOverlay, exec, hc, home, notify, openOverlay, props, readTextFile, terminals, theme } from "herdr";
const name = "dotfiles-abtop";
// The shortcut and the dialog's title bar are two copies of this mod.
let visible;
async function monitor() {
    const binary = home() + "/.local/bin/abtop";
    const live = terminals().find(t => t.state === "live" && !t.address.includes("/") && t.name === name);
    if (live) {
        if (live.argv?.[0] !== binary)
            throw new Error("Terminal name already in use: " + name);
        return live.address;
    }
    // Only launch the installed build with session summaries disabled.
    const stamp = await readTextFile(home() + "/.local/share/abtop/dotfiles-build.json");
    const hash = await exec("/usr/bin/sha256sum", ["--", binary]);
    if (!stamp || hash.code !== 0 || hash.stdout.split(" ")[0] !== JSON.parse(stamp).sha256) {
        throw new Error("Cannot verify abtop. Check the Herdr installation.");
    }
    const result = await hc(["run", "--json", "--bg", "--name", name, "--no-parent", "--rm",
        "--cwd", home(), "--", binary, "--mouse"]);
    if (result.code !== 0)
        throw new Error(result.stderr || result.stdout);
    return JSON.parse(result.stdout).address;
}
export default class Monitor extends View {
    id = "";
    init(_props, cx) {
        this.id = props()?.overlay;
        if (checking() || !this.id)
            return;
        if (props()?.titlebar) {
            // Hot reload keeps the dialog but resets module state.
            visible = this.id;
            return;
        }
        cx.spawn(async () => {
            try {
                if (visible)
                    return closeOverlay(visible);
                const terminal = await monitor();
                // A terminal dialog takes the keyboard immediately. A window leaves it on the agent.
                visible = openOverlay({
                    kind: "dialog", width: 0.9, height: 0.8,
                    layout: { type: "column", children: [
                            { type: "block", size: { px: 34 }, content: { mod: "monitor", props: { titlebar: true } } },
                            { type: "block", content: { terminal } },
                        ] },
                });
            }
            catch (error) {
                notify({ title: "Cannot open Monitor", body: String(error), level: "error" });
            }
            finally {
                closeOverlay(this.id);
            }
        });
    }
    close() {
        if (visible === this.id)
            visible = undefined;
    }
    render() {
        if (!props()?.titlebar)
            return div();
        const t = theme();
        return h_flex().size_full().px(12).gap(12).items_center().bg(t.surface).text_size(13)
            .child(div().flex_1().font_semibold().text_color(t.foreground).child("Monitor"))
            .child(div().text_color(t.muted).child("q to stop"))
            .child(div().id("hide").cursor_pointer().px(8).py(3).rounded(5).text_color(t.foreground)
            .hover(s => s.bg(t.hover)).on_mouse_down("left", (_, cx) => cx.stop_propagation())
            .on_click(() => closeOverlay(this.id)).child("Hide  Ctrl+Shift+M"));
    }
}
