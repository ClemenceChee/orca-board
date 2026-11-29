# Remote access

For people whose Orca runs on one machine (a workstation, a build box) and who want to watch the board from another.

> [!WARNING]
> **The board has no authentication.** Anyone who can reach its port can read every run: objectives, task specs,
> results and the full text of agent messages. It listens on `127.0.0.1` only, on purpose, and has no option to bind
> another interface. Do not put it behind a public port forward or a public reverse proxy.

Both options below keep the board on `127.0.0.1` and bring your own device to it. They are also the way in for people
who run Orca headless only (`orca serve`, no desktop app). With the Orca desktop app and workspaces on an SSH host,
you can instead show the board inside Orca: see [Orca Board inside Orca](orca-panel.md#desktop-orca-with-workspaces-on-an-ssh-host).

The board answers only requests addressed to `127.0.0.1`, `localhost` or `[::1]` with its own port, which keeps
other web pages from reading it (see [security model](../explanation/security.md)). If your browser reaches it under
another name or port, tell the board with `--allow-host` (repeatable) or `ORCA_BOARD_ALLOWED_HOSTS`
(comma-separated). Without it you get `421 Misdirected Request` and a short page naming the exact flag to add.

## SSH tunnel

From the machine you want to watch on:

```sh
ssh -N -L 8510:127.0.0.1:8510 you@orca-host
```

Then open <http://127.0.0.1:8510> locally. The tunnel lives as long as the `ssh` command; add `-f` to send it to the
background. Use the same port on both ends when you can: the browser then asks for `127.0.0.1:8510`, which the board
already answers, so it needs no extra flag.

If 8510 is taken locally, pick another local port, `-L 8511:127.0.0.1:8510`, open port 8511, and start the board on
the Orca host with that local address allowed:

```sh
orca-board --allow-host 127.0.0.1:8511 --allow-host localhost:8511
```

## Private VPN

A mesh VPN such as Tailscale, or plain WireGuard, gives your devices a private network. On the Orca host, expose the
board only on that private network, for example with the VPN's own serve feature or a reverse proxy bound to the VPN
address, and restrict it to your own devices with the VPN's access controls. Check that the port is not reachable from
outside the VPN before you rely on it.

The browser then asks for the VPN or proxy name, so allow that name (a bare name allows any port; `name:port` only
that port). For a serve feature that publishes the board as `https://board-host.your-vpn.example`:

```sh
orca-board --allow-host board-host.your-vpn.example
# or, for a systemd unit or another service manager:
ORCA_BOARD_ALLOWED_HOSTS=board-host.your-vpn.example
```

Only allow names you control. A proxy must pass the original `Host` header through (most do by default) or rewrite
it to `127.0.0.1:<port>`.

## Things to keep in mind

- The SSE stream (`/api/events`) is a long-lived HTTP response. A proxy in front of the board must not buffer it
  (for nginx: `proxy_buffering off;`).
- Everything is read-only, but the content is not public. Treat the board like the database it reads.
