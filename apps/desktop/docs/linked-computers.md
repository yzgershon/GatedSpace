# Linked computers

Use the laptop’s GatedSpace interface to work in a folder on a desktop. Both windows talk to the same agent process on the desktop. The terminal, Git commands, file edits and model calls for a linked workspace run there. You can use the laptop’s other workspaces locally at the same time.

## Pair two personal PCs

Use two computers you trust and control. Pairing lets the laptop read and change files, access conversations and run commands with the desktop user’s privileges. Treat this as granting shell access. A project folder is not a security boundary.

1. Connect both computers to Tailscale. They need to see one another and reach the desktop’s Tailscale IPv4 address on TCP port 41824. Leave the public internet port closed.
2. Open regular GatedSpace 1.18.80 or later on both computers. If you used Link Preview, pair once in the regular apps. The preview uses a separate connection and keeps its own settings and projects. You can leave it open during setup. Sign in to the desired provider on the desktop or use an installed local model.
3. On the desktop, open **Settings → Account → Linked computers** and choose **Allow pairing**. There is a two-minute window to start pairing.
4. On the laptop, choose **Find a desktop**, find the intended computer, then choose **Pair**. Compare all eight digits on the two screens and verify both computer names. If they agree, confirm on each computer. Cancel an unexpected request or mismatched code.
5. Open a desktop workspace marked with a monitor in the laptop sidebar. You can also select **Browse workspaces** and filter by the desktop name. Check the computer shown to the left of the tabs. Choose **Desktop sessions** on the right to open a conversation or start Claude, Codex, Gemini or Ollama on that computer. When the window is narrow, hover over the icons for the computer name and session menu.

**Linked computers** works independently of account sync. If the pair is connected but the list is empty, choose **Add repository → Open from folder** in the same GatedSpace profile on the desktop. The new workspace should appear on the laptop automatically. Confirm the desktop name in the title bar before starting work. Opening the same folder name on each computer creates two working copies.

Leave the desktop awake with GatedSpace running. **Keep this desktop awake while plugged in** is optional and starts off. The display can still turn off. This setting does not keep the laptop awake, override a deliberate sleep command or start GatedSpace after a reboot.

## Organizing desktop work from your laptop

The desktop name and a colored edge identify linked projects, even when collapsed. A dashed edge and offline monitor mean the desktop is disconnected. Type the computer name in sidebar search to find its projects. With a linked project, workspace or agent session focused in the sidebar, press **F2** to rename it.

- Right-click the project or its main checkout and choose **Rename project**. Right-click an additional worktree and choose **Rename workspace** to change just that workspace. Both names are saved on the desktop. The folder path and Git branch stay the same.
- Right-click an agent session and choose **Rename session**, edit its pane title, or use the pencil beside the conversation in **Desktop sessions**. You can rename a saved session without resuming it. A name for a tab containing several panes belongs to the group on this screen.
- Right-click a linked workspace to copy its desktop path or branch, or open **Desktop sessions**. You can also copy a session name from its right-click menu.

Use matching updates on both computers for project and session renames. If you lose the connection before a change is confirmed, reconnect and check the name before trying again.

## Moving between computers

- Use the desktop workspace as the working copy. Existing laptop folders and laptop-only conversations stay on the laptop. For a laptop-only project, first make a private backup, bring the intended revision and any uncommitted work to the desktop, then check the branch and files there. Never copy credentials or a running application database. Start a desktop session with a short handoff if its provider history is unavailable.
- Laptop tabs are views. Closing one leaves the desktop session alone. A stopped or saved session may ask you to resume it. For provider sign-in, account changes and local device permissions, use the desktop.
- A terminal can take a moment to reattach after the computer reconnects. Wait for **Input paused** to clear before typing. The laptop never queues shell input for later replay. If the connection dropped as you sent a command, check its result before running it again.
- Save an edit to make it visible on the other computer. Unsaved editor drafts stay in their own window. Open files without edits refresh after reconnecting. If both computers edited a file, **Keep editing** preserves your draft, **Reload from desktop** discards your draft, and **Overwrite** replaces the newer file on the desktop.
- Linked HTML files open in the editor. File Explorer, external editors and separate administrator terminals are local actions. Open those on the computer that owns the folder.
- In linked Codex and Claude conversations, images travel with the message. Plain text files up to 200 KB appear in the draft for review. For other documents and folders, refer to the file on the desktop. Laptop paths can point to different files on the desktop.
- Laptop sleep and network changes can interrupt the view. The desktop keeps working while its app, provider and network are available. On reconnect GatedSpace subscribes to the desktop state again. If a send or save was interrupted, check the conversation or file before repeating it. There is no offline write queue.
- For a missing computer, check Tailscale on each PC, wake the desktop and check that access is active. Use **Refresh computers** while discovering a desktop, or **Retry** to check a saved connection. Only one desktop and laptop can form a pair in a profile at a time.
- **Pause access** on the desktop disconnects the laptop while retaining the pairing. **Resume access** lets it reconnect. To remove trust, choose **Revoke access** on the desktop, then **Forget desktop** on the laptop. Forgetting on one side alone does not remove trust on the other. Changing the desktop identity requires pairing again.

## Developer checks

From `apps/desktop`, run the unit tests and the Node transport test. The latter opens loopback listeners and uses disposable peer identities, a test workspace endpoint and simulated agent events.

```powershell
bun test --isolate ./src/main/lib/linked-devices/linked-devices.test.ts ./src/renderer/lib/linked-devices/panes.test.ts ./src/renderer/lib/linked-devices/rename.test.ts
$testFile = Join-Path ([IO.Path]::GetTempPath()) ("gatedspace-transport-" + [Guid]::NewGuid() + ".cjs")
bun build scripts/linked-devices/transport.ts --target node --format cjs --outfile $testFile
if ($LASTEXITCODE -eq 0) { node $testFile }
```

For a physical-device check, use an expendable project and matching builds. Test creating a session in each direction, then close the laptop app during a reply. Verify that the desktop finishes and the laptop shows the reply exactly once after reopening. Save a small file from the laptop and check its bytes on the desktop. Run a harmless working-directory check in the linked terminal. Confirm that a similarly named local project is unchanged. Finally test pause, reconnect and revoke with no sensitive work active. Record the actual machines and provider used separately from loopback results.
