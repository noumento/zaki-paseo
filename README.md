# Zaki Paseo

Zaki reads your work tools through your own Claude account, keeps track of the people and the work in them, and each day tells you what needs you. It runs inside the Paseo app on your computer, and everything it keeps stays there as plain pages you can read and correct.

## Set up in two steps

1. **Open Claude Code.** It is the **Code** tab in the Claude desktop app, which you can get from [claude.ai/download](https://claude.ai/download). You need a paid Claude plan, such as Pro or Max. If it asks you to choose a folder, choose one that is not your Zaki folder, such as Downloads.
2. **Paste this message and press Enter.** Then answer Claude's questions as it goes.

```text
Please set up Zaki Paseo on this computer for me. If this chat is open in my Zaki folder, stop and tell me. Otherwise, use your own shell to download the setup guide from https://raw.githubusercontent.com/noumento/zaki-paseo/main/SETUP.md into your system's temporary folder (on Windows with Invoke-WebRequest -UseBasicParsing, on a Mac with curl), and read the whole file before you do anything else. Then follow it step by step. Ask me before you install or change anything, and explain each step in plain words.
```

## What Claude will do

Claude checks your computer first, then asks your permission before each install or change. Along the way it sets up:

- the Paseo app, where Zaki lives
- Claude Code, signed in with your Claude account
- a few Paseo settings, and Zaki itself

When a step needs you, such as signing in or switching on a setting, Claude tells you exactly what to click. It never asks for a password, key or token. At the end, Zaki opens in Paseo and you choose which of your tools it may read.

To update Zaki later, paste the same message again. Claude sees that Zaki is already set up and updates it. To remove Zaki, paste the message and add that you want it removed. Your Zaki folder stays on your computer either way.

## What you need

- A Windows 10 or 11 computer with an Intel or AMD processor, or a Mac with macOS 13 or newer. Zaki cannot run yet on Windows computers with ARM processors. Most Windows computers use Intel or AMD, and Claude checks this before it changes anything.
- A paid Claude plan.

## Your data

Zaki keeps everything it learns in a folder named Zaki on your computer. It reads your tools only through your own Claude account.

## Who may use it

Zaki Paseo is free for personal, non-commercial use under the PolyForm Noncommercial License 1.0.0. The full terms are in [LICENSE](LICENSE).
