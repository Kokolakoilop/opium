# Opium

A canvas browser. Tabs sit on an open field, and any tab without a purpose fades away.

## Start it

**Windows:** run `Opium-Setup.exe`. Nothing else is needed.

**From this source folder:**

1. Install [Node.js](https://nodejs.org) (the LTS version).
2. Windows: double-click `start-windows.bat`. Mac or Linux: run `sh start.sh` in this folder.

The first start downloads Electron, so it needs internet and takes longer.

## How tabs behave

| You want to | Do this |
|---|---|
| Open a page | Type in the top box (Ctrl/⌘ T) |
| Move around, zoom | Drag the background; Ctrl/⌘ + scroll |
| Stop a tab fading | Click its poppy (Ctrl/⌘ K), or give it a purpose (Ctrl/⌘ P) |
| Lock a tab to your screen | Lock icon (Ctrl/⌘ Shift L). It stays put while the canvas moves, and is marked as kept |
| Group tabs | Shift-click or Shift-drag to select, then Group (Ctrl/⌘ G). Tabs in a *named* group don't fade |
| Compress a group | Compress, on the group's label |
| Go back in time | Time machine (Ctrl/⌘ H) |
| Search pages you read | Ctrl/⌘ Shift F |
| Rename or delete a canvas | Right-click its name |

"Fade after" is set per canvas. On your own canvases the clock stops while Opium is closed. Shared canvases keep counting.

## Shared canvases

Press + and choose "New canvas to share". The invite is copied for you. The other person presses + and "Join with an invite".

- As it stands this works for people on the **same network**. Your firewall may ask you to allow port 4820.
- For friends elsewhere, run `npm run relay` on a server, behind an HTTPS proxy so the address is `wss://`. That relay lets anyone who can reach it create canvases by sending `{"t":"hello","create":{"name":"…"},"name":"…"}`; the reply contains the room code, and the invite is `wss://your-server/#code`.
- Everyone with the invite can edit. Tab addresses, titles and purposes are shared; page contents, logins and time machine pictures are not.
- `ws://` connections are not encrypted. Don't use them on networks you don't trust.

## Privacy

The time machine keeps page text and pictures for 30 days in Opium's data folder on this computer, **unencrypted**. It skips the text and picture of pages showing a password, card or one-time-code field. That check can miss things, so use "Never remember this site" (the ⋯ menu) for banking and similar sites.

## Known limits

- This is a prototype. It has no ad blocker, extensions, bookmarks, password manager or malicious-site warnings.
- Some sites, Google sign-in among them, may refuse to log you in. Pop-up sign-in windows open as tabs and may not finish.
- The eight most recently used tabs stay live. Older ones become pictures and reload when clicked, so unsaved form text in them is lost.
- Update Electron often (`npm i -D electron@latest`), because that is where browser security fixes come from.

## If it won't start

Opium shows the error and saves it to `%APPDATA%\Opium\error.log` (or `opium`).

## Files

To rebuild the Windows installer, install NSIS and run `npm run dist`.

`main.js` app and permissions, `history.js` time machine storage, `server/relay.js` shared canvases, `app/` everything you see.
