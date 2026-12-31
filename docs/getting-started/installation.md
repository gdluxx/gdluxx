# Installation

Only Docker installation is supported.

::: tip Already running gdluxx?  
If you're upgrading an existing install (specifically v0.15.0 or earlier) rather
than starting fresh, see the [Upgrading](./upgrading.md) guide instead. It
covers breaking changes and a few steps to take before you update.  
:::

### Quick Start

:::danger ⚠️ **Critical: Directory Permissions** ⚠️  
You **MUST** create the bind mount directory (`data`) before starting the
container. The container runs as user `1000:1000`, not root, and _cannot modify
host directory permissions_ for you.

If you skip step 1, Docker will create the directory as `root`, and the
container will fail to start because of permission errors.  
:::

::: tip Custom paths: Want your data elsewhere?

Create the directory first:

```bash
mkdir -p ~/Documents/gdluxx
```

Then update your compose `volumes` to: `- ~/Documents/gdluxx:/app/data`  
:::

1.  ⚠️ Create the data directory first ⚠️

    ```bash
    mkdir data
    ```

2.  Copy environment file.
    - Or you can
      [copy it from here](https://github.com/gdluxx/gdluxx/blob/main/.env.example)

    ```bash
    cp .env.example .env
    ```

3.  Generate your `AUTH_SECRET`. (<small>[Windows Note](#windows-note)</small>)

    ```bash
    openssl rand -hex 32
    ```

4.  Paste your generated `AUTH_SECRET` into your `.env` file.

    ```bash
    AUTH_SECRET=<paste the value from step 3>
    ```

5.  Configure your `ORIGIN`.

    The `ORIGIN` environment variable is **mandatory**. It tells _gdluxx_ what
    domain to expect for all requests. This helps prevent CSRF issues, and its
    scheme also decides whether the session cookie is marked `Secure`.
    - An `http://` ORIGIN issues plain cookies
    - An `https://` ORIGIN issues `Secure` cookies

    In your `.env` file, set `ORIGIN` to the URL you will use to access the
    application.

    - **Most common:** If you're accessing the app via `http://localhost:7755`,
      you don't need to do anything. The `docker-compose.yml` file already sets
      a default `ORIGIN` of `http://localhost:7755`.
    - **Network access:** If you're accessing the app from another device on
      your network, set `ORIGIN` to your server's IP address so it's exposed.
    - **Reverse proxy:** If you're using a reverse proxy with HTTPS, set
      `ORIGIN` to your domain.

    For more specifics, see the comments in the `.env.example` file.

6.  Create a `docker-compose.yml` file.

    ```yaml
    name: gdluxx

    services:
      gdluxx:
        image: ghcr.io/gdluxx/gdluxx:latest
        container_name: gdluxx
        ports:
          - '7755:7755'
        volumes:
          - ./data:/app/data
        environment:
          - 'AUTH_SECRET=${AUTH_SECRET:?AUTH_SECRET must be set - generate one
            with: openssl rand -hex 32}'
          - ORIGIN=${ORIGIN:-http://localhost:7755}
          # Normally leave this unset and the right value is chosen automatically
          # based on whether ORIGIN starts with http:// or https://
          - USE_SECURE_COOKIES=${USE_SECURE_COOKIES:-}
          - GDLUXX_GDL_POLICY=${GDLUXX_GDL_POLICY:-}
          - GDLUXX_MAX_CONCURRENT_JOBS=${GDLUXX_MAX_CONCURRENT_JOBS:-}
          - GDLUXX_MAX_CONCURRENT_JOBS_PER_HOST=${GDLUXX_MAX_CONCURRENT_JOBS_PER_HOST:-}
          - GDLUXX_SAME_HOST_START_DELAY_SECONDS=${GDLUXX_SAME_HOST_START_DELAY_SECONDS:-}
          - GDLUXX_SHUTDOWN_TIMEOUT_SECONDS=${GDLUXX_SHUTDOWN_TIMEOUT_SECONDS:-}
          # Only behind a reverse proxy. See the Reverse Proxy guide
          - TRUSTED_PROXY_HEADER=${TRUSTED_PROXY_HEADER:-}
        restart: unless-stopped
        deploy:
          restart_policy:
            condition: on-failure
            max_attempts: 3
            delay: 3s
    ```

7.  Run `docker compose up -d`.

    ```bash
    docker compose up -d
    ```

### FFmpeg image

The default image doesn't include [FFmpeg](https://ffmpeg.org/). Some gallery-dl
features need it, such as the `ugoira` post-processor that converts Pixiv Ugoira
animations to video. If you use them, switch to the `-ffmpeg` image. It's
otherwise identical, but considerably larger.

```yaml
services:
  gdluxx:
    image: ghcr.io/gdluxx/gdluxx:latest-ffmpeg
```

Every release is published in both variants, so a pinned version works the same
way: `ghcr.io/gdluxx/gdluxx:<version>-ffmpeg`

### gallery-dl policy

`GDLUXX_GDL_POLICY` is a server setting, not a per user preference. It decides
how much of gallery-dl is available.

**Unrestricted mode is the default.** gdluxx is made for one person, so
gallery-dl works the way it does on its own: every option and config setting is
available, including `--exec`, filters, and paths outside the data directory.
gallery-dl also reads its usual config files and gets the server's environment
variables, apart from `AUTH_SECRET`.

::: warning

In Unrestricted mode, anyone who can log in to your gdluxx can run commands on
the machine or container it runs in. Use Restricted mode if your instance is
reachable from the internet or other people can log in.

:::

**Restricted mode:**

- Blocks gallery-dl settings and options that can run commands or load code.
  That includes `--filter`, `--chapter-filter`, filter settings, and conditional
  values, since gallery-dl runs those as Python.
- Limits configured paths to the directories gdluxx normally allows.
- Ignores gallery-dl config files outside gdluxx, like
  `~/.config/gallery-dl/config.json`. Move anything you need from those into the
  gdluxx config editor.
- Only passes gallery-dl the environment variables it needs, such as `PATH`,
  `HOME`, and the proxy and certificate ones.

The
[config page guide](../user-guide/config-page.md#policy-checks-in-restricted-mode)
has the full list of blocked settings.

Structural JSON validation, Docker path rewriting, authentication, and other
security controls are the same in both modes.

To use Restricted mode in a Compose deployment, set the value in `.env`; the
supplied `docker-compose.yml` passes it into the container:

```dotenv
GDLUXX_GDL_POLICY=restricted
```

For a direct deployment, set the variable in the process environment:

```bash
export GDLUXX_GDL_POLICY=restricted
```

Leaving the variable unset or empty, or setting it to `unrestricted`, gives you
Unrestricted mode. Values are case-sensitive, and surrounding whitespace is
significant. Anything else is treated as Restricted, in case it was a typo, and
logs a warning that does not include the invalid value.

The setting is read once during process startup. Recreate the container or
direct process after changing the value.

### Job queue

gdluxx runs up to 5 gallery-dl jobs at once. Jobs submitted beyond that show as
Waiting and start, oldest first, as running jobs finish. Waiting jobs survive a
restart.

| Variable                               | Default  | Accepted values |
| -------------------------------------- | -------- | --------------- |
| `GDLUXX_MAX_CONCURRENT_JOBS`           | 5        | 1 to 100        |
| `GDLUXX_MAX_CONCURRENT_JOBS_PER_HOST`  | no limit | 1 to 100        |
| `GDLUXX_SAME_HOST_START_DELAY_SECONDS` | no delay | 0 to 3600       |

The per-host limit caps how many jobs run at once for the same website, and the
start delay spaces out job starts for the same website. Both are off unless set.
A direct-link batch counts against the limit of every website it downloads from.

Set the variables in `.env` the same way as `GDLUXX_GDL_POLICY`. Empty values
use the defaults. An invalid or out-of-range value also uses the default and
logs a warning at startup. The values are read once during process startup, so
recreate the container or direct process after changing them.

### Stopping gdluxx

When gdluxx stops, it asks running jobs to quit and gives them up to 8 seconds
in total before forcing them. Those jobs show up as failed, and you can retry
them once it's back up. Waiting jobs just pick up where they left off.

Set `GDLUXX_SHUTDOWN_TIMEOUT_SECONDS` (1 to 300) to change the limit. Docker
kills a container after 10 seconds by default, so for anything longer than 8 you
also need to raise `stop_grace_period`:

```yaml
services:
  gdluxx:
    stop_grace_period: 40s
    environment:
      - GDLUXX_SHUTDOWN_TIMEOUT_SECONDS=30
```

### Custom download location

By default, downloads are saved inside `/app/data/downloads` in the container
(so they land in `./data/downloads` on your host). If you want downloads to go
somewhere else entirely, such as a second drive, set the `DOWNLOAD_PATH`
environment variable and add a second bind mount for it.

```yaml
services:
  gdluxx:
    volumes:
      - ./data:/app/data
      - /path/to/big/drive:/app/downloads
    environment:
      - DOWNLOAD_PATH=/app/downloads
```

When `DOWNLOAD_PATH` is set, gdluxx rewrites your `config.json` paths
(`extractor.base-directory`, `path`, `part-directory`) to point at that location
instead of `/app/data/downloads`. The value must be an absolute path inside the
container (it must start with `/`), like `/app/downloads` above. If you don't
set it, nothing changes, everything defaults to `/app/data/downloads` as before.

If you're adding `DOWNLOAD_PATH` to an existing install, open the Config page
and re-save your config, gdluxx will migrate the download paths to the new
location for you.

### Custom path on bare metal

Outside Docker, gdluxx has no path-rewriting step, so a `config.json` path
(`base-directory`, `archive`, `part-directory`, `cookies`, `cache.file`, …) must
resolve under its data directory or it's rejected, see
[Rejected Settings](../user-guide/config-page.md#rejected-settings). If your
downloads live on a separate mount, set `GDLUXX_CONFIG_PATH_ROOTS` in your
`.env` to that mount's absolute path (colon-separated for more than one). This
is a process-environment setting, the same trust level as
`DOWNLOAD_PATH`/`FILE_STORAGE_PATH`, it can't be set from the config editor or
an API request.

### Windows Note {#windows-note}

:::info Windows Users  
If you are on Windows, you may not have `openssl`. You can use the Windows
Subsystem for Linux (WSL), Git Bash, or an alternative tool like
[CryptoTool's OpenSSL](https://www.cryptool.org/en/cto/openssl/) to generate the
secret.

Also, I know nothing about Windows these days. I've never used WSL, Git Bash, or
Docker on Windows. Maybe you do have `openssl`. Unfortunately, I won't be able
to assist with troubleshooting any issues that may arise if you're on Windows.

This also means I've not tested any of this on Windows.  
:::
