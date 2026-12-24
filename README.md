<div align="center">
  <img src="assets/logo.svg" alt="JSc logo" width="100" height="100"/>

A lightweight JavaScript-to-native compiler written in pure Node.js.

![Backend](https://img.shields.io/badge/Backend-LLVM%20IR-323330?style=for-the-badge)
![Dependencies](https://img.shields.io/badge/Dependencies-0-F0DB4F?style=for-the-badge&labelColor=323330)
[![License](https://img.shields.io/badge/License-MIT-059669?style=for-the-badge)](LICENSE)
</div>

## Introduction

`jsc` compiles JavaScript directly into native executables with **zero npm dependencies**. Types are inferred automatically and compiled with a small C runtime into a fast native binary.

<img src="assets/demo.gif" width="840" height="400"/>

## Quick Start

### Prerequisites

- **Node.js 18+**
- **Zig** _(recommended for cross-compilation, e.g. `winget install zig.zig` / `brew install zig`)_ or **Clang** on your `PATH`.

Verify anytime with `jsc info`.

### Install

```sh
# Global install
npm install -g @gamatek/jsc

# Or from source
git clone https://github.com/Gamatek/jsc.git
cd jsc
npm link
```

### Run & Build

```sh
# Run directly (dev mode, cached)
jsc run examples/hello.js
jsc run examples/qrcode.js
jsc run app.js -- --port 3000

# Build a native binary -> build/debug/ or build/release/
jsc build examples/qrcode.js
jsc build examples/qrcode.js -r

# Cross-compile -> build/<target>/release/
jsc build examples/qrcode.js -r --target x86_64-linux-musl

# Project workflow
jsc new my-app && cd my-app
jsc check            # type-check & verify IR without linking
jsc run              # compile (cached) and run src/main.js
jsc build --release  # build/release/my-app[.exe]
```

## CLI Reference

```text
USAGE
  jsc [options] <command> [args...]   Run a compiler command
```

| Command                    | Alias | Description                                                                    |
| -------------------------- | ----- | ------------------------------------------------------------------------------ |
| `jsc build [file]`         | `b`   | Compile project or file into `build/` (`debug` by default, `-r` for `release`) |
| `jsc run [file] [-- args]` | `r`   | Compile and run project entry or file                                          |
| `jsc check [file]`         | `c`   | Type-check and verify LLVM IR without linking                                  |
| `jsc new <dir>`            | -     | Scaffold a new `jsc` project                                                   |
| `jsc init`                 | -     | Initialize a `jsc` project in the current directory                            |
| `jsc info`                 | -     | Display toolchain, host target, runtime, and project info                      |
| `jsc targets`              | -     | List available targets from Zig and configured aliases                         |
| `jsc clean`                | -     | Remove `build/` artifacts                                                      |
| `jsc help [command]`       | -     | Show help for a command                                                        |

### Common Options

| Option                | Description                                                                  |
| --------------------- | ---------------------------------------------------------------------------- |
| `-r, --release`       | Optimize for release (`-O3`, stripped)                                       |
| `-o, --output <file>` | Custom output binary path                                                    |
| `--target <triple>`   | Cross-compilation target triple or alias from config                         |
| `-O0` .. `-O3`        | Override LLVM optimization level                                             |
| `--emit-ir`           | Print generated LLVM IR to stdout without linking                            |
| `--keep-ir`           | Save the generated `.ll` file next to the binary                             |
| `-v, --verbose`       | Detailed 4-stage pipeline breakdown (`bundle`, `analyze`, `codegen`, `link`) |
| `-q, --quiet`         | Suppress status output                                                       |
| `--color <mode>`      | Color output: `auto`, `always`, `never`                                      |
| `-C <dir>`            | Run as if started in `<dir>`                                                 |
| `--list`              | List built-in commands and external `jsc-*` plugins in `PATH`                |

## Configuration

`jsc` loads configuration automatically (highest priority first): `./jsc.config.json` → `./package.json#jsc` → `~/.jsc/config.json`.

```json
{
    "toolchain": "zig",
    "defaultTarget": null,
    "targets": {
        "linux-x64": "x86_64-linux-musl",
        "linux-arm64": "aarch64-linux-musl",
        "macos-arm64": "aarch64-macos",
        "win-x64": "x86_64-windows-gnu"
    }
}
```

Then build with a short alias: `jsc build -r --target linux-x64`.

## Architecture

```mermaid
flowchart TD
    SRC([".js source files"]) --> LEX["src/lexer.js<br/>Token stream"]
    LEX --> PAR["src/parser.js<br/>AST"]
    PAR --> BND["src/bundler.js<br/>ES module linker"]
    BND --> ANA

    subgraph ANA["src/analyzer/ - Static Type Inference"]
        direction LR
        A1["hoist.js<br/>Pass 1 · declarations"] --> A2["statements.js · expressions.js<br/>builtins.js<br/>Pass 2 · inference"]
        A2 --> A3["constraints.js<br/>Pass 3 · solve & finalize"]
        A4["types.js<br/>Unification & scopes"] -.-> A1
        A4 -.-> A2
        A4 -.-> A3
    end

    ANA --> CG

    subgraph CG["src/codegen/ - LLVM IR Emitter"]
        direction LR
        C1["layout.js<br/>runtime-decls.js"] --> C2["emitter.js · calls.js<br/>values.js · promises.js"]
        C2 --> C3["index.js<br/>Module assembly & @main"]
    end

    CG --> IR(["LLVM IR (.ll)"])
    RT(["runtime/*.c<br/>core · string · array<br/>collections · async"]) --> LINK
    IR --> LINK["zig cc / clang<br/>-O0 .. -O3"]
    LINK --> BIN(["Standalone Native Binary"])
```

## Progress

<p align="center">
  <img src="assets/test262.svg" alt="test262 Core JS progress"/>
</p>

<p align="center">
  <img src="assets/nodejs.svg" alt="Node.js v24.24.0 LTS progress"/>
</p>

## Testing

The test suite compiles programs natively and compares their exact `stdout`/`stderr` output against Node.js:

```sh
npm test
```

You can also benchmark compliance against a local clone of [TC39 test262](https://github.com/tc39/test262):

```sh
node scripts/test262.js test/language/expressions --check-only --limit 500
```

## License

Licensed under **MIT**. See [LICENSE](LICENSE) for the full text.
