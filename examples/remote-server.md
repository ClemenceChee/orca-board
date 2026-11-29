# A board on a remote Orca server

For an Orca that runs headless on another machine (`orca serve` on a build box, a remote runtime) while you work in
the Orca desktop app or a browser on your laptop. The remote Orca keeps its own `orchestration.db`, which your laptop
cannot read, so a board server runs next to it and your laptop reads that server over HTTPS.

Placeholders: `board.example.ts.net` is the remote board's name on your private VPN or reverse proxy, and `you@build`
is your SSH login on the remote host. Replace both.

> [!WARNING]
> The board has no authentication. Publish it only on a private network you control (a VPN such as Tailscale or
> WireGuard, restricted to your own devices), never on a public port or a public reverse proxy.
> See [remote access](../docs/guides/remote-access.md).

## On the remote host

1. Install the board and check that it finds Orca's database:

   ```sh
   uv tool install orca-board      # or: pipx install orca-board
   orca-board --once | head -c 300
   ```

2. Publish `127.0.0.1:8510` over HTTPS on your private network only, for example with your VPN's serve feature
   (Tailscale: `tailscale serve --bg 8510`) or a reverse proxy bound to the VPN address. A proxy must not buffer the
   event stream (`/api/events`; for nginx `proxy_buffering off;`) and must pass the `Host` header through.

3. Start the board so it accepts that name, and keep it running as a service:

   ```sh
   orca-board --allow-host board.example.ts.net
   ```

   For a service, print the unit from the installed command and add the allowed name to it
   (`Environment=ORCA_BOARD_ALLOWED_HOSTS=board.example.ts.net` in the `[Service]` section):

   ```sh
   orca-board --print-systemd-unit > ~/.config/systemd/user/orca-board.service
   systemctl --user daemon-reload && systemctl --user enable --now orca-board
   ```

4. From your laptop, check it answers: `curl -fsS https://board.example.ts.net/api/health`.
   A `421` means the name is missing from `--allow-host`.

No VPN? An SSH tunnel works without publishing anything: `ssh -N -L 8511:127.0.0.1:8510 you@build` on the laptop,
then `--allow-host 127.0.0.1:8511` on the remote board and `http://127.0.0.1:8511` as the address below.

## On the desktop

**Orca desktop app.** Add the remote board to **Settings → Plugins → Orca Board → Board sources**, next to this
desktop's own runs (block 2 of [board-sources.txt](board-sources.txt)):

```text
This desktop = local
Build server = https://board.example.ts.net
```

The run rail lists both, each under its label with a live / reconnecting / unreachable dot. A run that both Orcas
hold (a desktop working through a remote runtime keeps copies) is listed once, with a badge per source.

**Browser.** Run a board server on the laptop with the remote as a source, and open <http://127.0.0.1:8510>:

```sh
orca-board --label Desktop --source "Build server=https://board.example.ts.net"
```

Your browser only talks to the laptop's board, which reads the remote one with GET requests to its documented
endpoints. Details: [sources](../docs/reference/configuration.md#sources) and the
[Orca plugin guide](../docs/guides/orca-panel.md#board-sources).
