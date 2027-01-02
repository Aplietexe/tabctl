# Assumptions

What we take for granted about the computers and the people that use tabctl. We write no code and no tests for cases that can only happen when one of these is false.

None of them excuses a broken promise under ["What always holds"](SPEC.md#what-always-holds): a script in the wrong tab, a password shown, a script that runs twice, or an answer that says more than tabctl knows.

## Computers

- Chrome runs on Windows 11 or macOS, in the signed-in session of the person. Agents can run on Linux too, also inside WSL, and use Chrome on another machine. tabctl does not support Chrome on Linux. Our checks use it there because that is fast, so a fault that only a Linux desktop can show is no fault of tabctl.
- Chrome is the current stable version, and updates itself.

## People and agents

- All machines belong to one person, who trusts their agents. Web pages are not trusted.
- The person uses the computer while agents work, also in the same second and in the same window. What they do comes first.

## Windows on the screen

- What counts is which app and which window the person is in, and where their keys go. Beyond what [SPEC.md](SPEC.md) says, tabctl promises nothing about the order of windows, the order of Alt+Tab, or which windows are minimised.
- If the helper that watches the front crashes, its protection is missing until it starts again.

## Changing them

A new or wider assumption states a fact about the computers, the people or the web, rules out a whole class of cases, and contradicts nothing in SPEC.md. A shortcut in the code is no assumption. The owner approves each one.

If a real case breaks an assumption, tell the owner which one and what happened. Change the assumption first and the program after that.

A limit that SPEC.md or its [extended version](SPEC-EXTENDED.md#18-not-solved) already accepts is not an open issue.
