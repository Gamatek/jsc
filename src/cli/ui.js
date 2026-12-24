import path from "node:path";

const SPINNER_FRAMES = ["⠋", "⠙", "⠹", "⠸", "⠼", "⠴", "⠦", "⠧", "⠇", "⠏"];

export function supportsColor(colorMode = "auto", stream = process.stdout) {
    if (colorMode === "always") return true;
    if (colorMode === "never") return false;
    if (process.env.NO_COLOR) return false;
    if (process.env.FORCE_COLOR && process.env.FORCE_COLOR !== "0") return true;
    return Boolean(stream.isTTY);
}

export function makeStyler(colorMode = "auto", stream = process.stdout) {
    const enabled = supportsColor(colorMode, stream);

    const wrap = (code) => (s) => (enabled ? `\x1b[${code}m${s}\x1b[0m` : s);
    return {
        enabled,
        jsBadge: wrap("1;30;43"), // black bold on JS yellow background
        accent: wrap("1;33"), // JS yellow bold
        accentSoft: wrap("33"), // JS yellow
        ok: wrap("32"), // green
        err: wrap("1;31"), // red bold
        bold: wrap("1"),
        dim: wrap("2"),
        cyan: wrap("36"),
    };
}

export function formatBytes(bytes) {
    if (bytes < 1024) return `${bytes} B`;
    if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`;
    return `${(bytes / (1024 * 1024)).toFixed(2)} MB`;
}

export function formatDuration(ms) {
    return ms >= 1000 ? `${(ms / 1000).toFixed(2)}s` : `${Math.round(ms)}ms`;
}

export function formatCount(n) {
    return Number(n).toLocaleString("en-US");
}

export function formatDisplayPath(filePath, cwd = process.cwd()) {
    const rel = path.relative(cwd, path.resolve(filePath));
    const display =
        rel && !rel.startsWith("..") && !path.isAbsolute(rel) ? rel : filePath;
    return display.replace(/\\/g, "/");
}

export function headerLine(
    styler,
    version,
    subtitle = "",
    stream = process.stderr,
) {
    const tail = subtitle ? `  ${styler.dim(subtitle)}` : "";
    stream.write(
        `${styler.jsBadge(" JSc ")} ${styler.bold(`v${version}`)}${tail}\n`,
    );
}

export function stepLine(styler, message, stream = process.stderr) {
    stream.write(`  ${styler.ok("✓")} ${message}\n`);
}

export function statusLine(styler, tag, message, stream = process.stderr) {
    stream.write(`${styler.accent("›")} ${styler.bold(tag)} ${message}\n`);
}

export function createSpinner(
    styler,
    { stream = process.stderr, enabled = true, indent = "  " } = {},
) {
    const isInteractive = Boolean(enabled && stream.isTTY);
    let timer = null;
    let frameIdx = 0;
    let currentText = "";
    let active = false;

    function render() {
        if (!isInteractive) return;
        const frame = styler.accent(
            SPINNER_FRAMES[frameIdx % SPINNER_FRAMES.length],
        );
        stream.write(`\r\x1b[2K${indent}${frame} ${currentText}`);
        frameIdx++;
    }

    function stopTimer() {
        if (timer !== null) {
            clearInterval(timer);
            timer = null;
        }
    }

    return {
        start(text) {
            currentText = text;
            if (!isInteractive) return;
            active = true;
            frameIdx = 0;
            render();
            stopTimer();
            timer = setInterval(render, 80);
            timer.unref?.();
        },
        update(text) {
            currentText = text;
            if (active && isInteractive) render();
        },
        clear() {
            stopTimer();
            if (active && isInteractive) {
                stream.write("\r\x1b[2K");
            }
            active = false;
        },
        succeed(text) {
            this.clear();
            if (enabled) {
                stream.write(`${indent}${styler.ok("✓")} ${text}\n`);
            }
        },
        fail(text) {
            this.clear();
            if (enabled) {
                stream.write(`${indent}${styler.err("✗")} ${text}\n`);
            }
        },
    };
}
