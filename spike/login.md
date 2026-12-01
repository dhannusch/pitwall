# Logging in inside the spike container

The owner does both logins. Pitwall code never reads, prints or stores a token. Neither should anyone running the spike: do not `cat` `spike/.env`, and do not paste its contents into chat, logs or issues.

Build the image first (see README.md). All commands run from the repo root.

## Claude Code: a long-lived token in `spike/.env`

1. On any computer where you can open a browser (your laptop is fine), run:

   ```sh
   claude setup-token
   ```

   Sign in with the Claude account whose plan the agent should use. The command prints a long-lived OAuth token.

2. Put it in `spike/.env`, which is gitignored and listed in `.dockerignore`, so it never enters the image:

   ```sh
   printf 'CLAUDE_CODE_OAUTH_TOKEN=%s\n' 'PASTE_TOKEN_HERE' > spike/.env
   chmod 600 spike/.env
   ```

3. The container gets it at run time with `--env-file spike/.env`. Check it without spending usage:

   ```sh
   docker run --rm --env-file spike/.env pitwall-spike claude auth status
   ```

## Codex: device login into a named volume

Codex keeps its login in `CODEX_HOME` (`/home/node/.codex` in the image). A named volume keeps it across container runs.

1. Run the login interactively. This is the only step that needs a TTY:

   ```sh
   docker run -it --rm -v pitwall-codex-home:/home/node/.codex pitwall-spike codex login --device-auth
   ```

2. Open the URL it prints on your phone or laptop, sign in with the ChatGPT account whose plan the agent should use, and enter the code. If ChatGPT refuses the device code, turn on device code login in ChatGPT's security settings and retry.

3. Check it:

   ```sh
   docker run --rm -v pitwall-codex-home:/home/node/.codex pitwall-spike codex login status
   ```

## Logging out

```sh
rm spike/.env
docker volume rm pitwall-codex-home
```

Revoke the Claude token from your Claude account settings if it was ever exposed.
