Zaki Paseo is a personal workspace inside Paseo. It reads the sources you already connect to your Claude account, keeps what it learns as plain markdown pages you can open and edit, turns what needs doing into a task board, and starts a Claude Code session for a task when you press Start.

## How it works

The plugin does no thinking of its own. Every read, summary and piece of task work runs in a Claude Code session that Paseo starts on your machine, signed in with your own Claude account. Background reading runs on a schedule and uses your Claude plan's allowance.

Everything Zaki keeps lives in one folder on your computer, the Zaki folder (by default a folder named Zaki in your home folder). It holds the sources it read, the pages it wrote from them, your tasks and your project pages, all as markdown files. Sources are never edited after they are saved, and every fact on a page links back to where it came from. Your own corrections win over what Zaki read.

## Setup

You need the Paseo desktop app, version 0.19.1 or newer, and Claude Code signed in with a Claude account. Your sources come through the connectors on that account; the first run in the app helps you choose the folder and find your connectors. Zaki does not use an API key: if `ANTHROPIC_API_KEY`, `ANTHROPIC_AUTH_TOKEN`, `CLAUDE_CODE_OAUTH_TOKEN`, `CLAUDE_CODE_USE_BEDROCK` or `CLAUDE_CODE_USE_VERTEX` is set where Paseo runs, Zaki's jobs do not start until it is removed.

It runs on Windows and macOS.

## What it reads and sends

The plugin itself makes no network calls. Your content reaches only your own Claude account and its connectors, through the Claude Code sessions it starts. Text written by other people, such as an email or a meeting note, is passed to sessions as quoted material, and anything drafted from it waits for your approval.
