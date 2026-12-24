# Telegram alerts for Claude

Get a Telegram message when Claude finishes a task or needs your answer.

This is a small remote MCP server that you host yourself on Cloudflare Workers. You set it up in the browser, without a terminal. It works with Claude on the web, desktop and mobile, and with Claude Code. It runs in the cloud, so alerts arrive when your computer is off.

[![Deploy to Cloudflare](https://deploy.workers.cloudflare.com/button)](https://deploy.workers.cloudflare.com/?url=https://github.com/puloxtor/claude-telegram-alerts-mcp)

You say this to Claude:

> Compare these three suppliers, and alert me in Telegram when you're done.

Your phone shows this:

> ✅ Done: The supplier comparison is ready

## What you need

- A Telegram account.
- A [Cloudflare](https://dash.cloudflare.com/sign-up) account. The free plan is enough for personal use.
- A GitHub or GitLab account. Cloudflare puts your own copy of the code there.
- A Claude account. Custom connectors work on every plan, and the Free plan allows one.

## Set it up

### 1. Create a Telegram bot

1. In Telegram, open [@BotFather](https://t.me/BotFather), send `/newbot` and follow the questions.
2. Copy the token it gives you. It looks like `1234567890:AAE...`. This is your `BOT_TOKEN`.
3. Open your new bot and press **Start**. A bot can't write to you before you do this.
4. Open [@userinfobot](https://t.me/userinfobot) and send it any message. The number after `Id` is your `CHAT_ID`.

### 2. Deploy to Cloudflare

1. Select the **Deploy to Cloudflare** button above.
2. Sign in to Cloudflare and connect GitHub or GitLab when it asks.
3. Fill in the three secrets:

   | Secret | Value |
   | --- | --- |
   | `BOT_TOKEN` | The token from BotFather |
   | `CHAT_ID` | Your numeric Telegram ID |
   | `PASSWORD` | A new password of 16 characters or more. Generate it in your password manager and save it there |

4. Deploy, and wait for the build to finish.
5. Open the Worker's `workers.dev` address in the browser. It says **Ready** and shows the address for Claude, which ends in `/mcp`. If a secret is missing, the page tells you which one.

### 3. Connect Claude

**Free, Pro, Max or Ultra plan**

1. Open [Customize > Connectors](https://claude.ai/customize/connectors) and choose to add a custom connector.
2. Paste the address that ends in `/mcp`, for example `https://claude-telegram-alerts.your-name.workers.dev/mcp`.
3. If Claude asks about sign-in, choose OAuth with automatic registration (DCR). Leave the client ID and secret empty.
4. Add it, then select **Connect** and enter your `PASSWORD`.

**Team or Enterprise plan**

1. An Owner opens [Organization settings > Connectors](https://claude.ai/admin-settings/connectors), selects **Add > Custom > Web** and pastes the same address.
2. You then open [Customize > Connectors](https://claude.ai/customize/connectors), find the connector with the **Custom** label, select **Connect** and enter your `PASSWORD`.

Colleagues see the connector in the list, but can't use it without the password. Anyone who has the password sends alerts to your chat.

**Claude Code**

```sh
claude mcp add --transport http --scope user telegram-alerts https://YOUR-WORKER.workers.dev/mcp
```

Then run `/mcp` in Claude Code, choose `telegram-alerts` and sign in.

### 4. Try it

Write this to Claude:

> Send me a test alert in Telegram.

If the tool isn't there, open the **+** menu in the chat, then **Connectors**, and turn it on.

## Use it

Claude sends an alert only when you ask for one. You can ask in a chat, in a scheduled task or in a project's instructions:

- "Alert me in Telegram when this is done."
- "If you need my answer, send me a Telegram alert."
- "Every weekday at 8:00, check these pages and alert me only if a price changed."

To get alerts without asking each time, add a line like this to your Claude preferences or to `CLAUDE.md`:

```text
When a task takes longer than a few minutes, send me one Telegram alert when it is done or when you need my answer.
```

There is one tool, `send_telegram_alert`:

| Input | Values |
| --- | --- |
| `kind` | `done` (✅ Done), `waiting` (⏳ Needs you) or `info` (🔔) |
| `message` | Plain text, up to 500 characters |

To change the words or the language of the labels, edit `PREFIX` at the top of [`src/index.js`](src/index.js) in your copy. Cloudflare deploys the change by itself.

## Troubleshooting

| What you see | What to do |
| --- | --- |
| Claude can't connect to the server | Check that the address ends in `/mcp`. Open the address without `/mcp` in the browser: it must say **Ready**. |
| The Worker says **Not ready yet** | In Cloudflare, open the Worker, then **Settings > Variables and Secrets**. Add the secret it names, with type **Secret**, and select **Deploy**. |
| `chat not found` | Open your bot in Telegram and press **Start**. Check that `CHAT_ID` is your ID and not the bot's. |
| `Unauthorized` | `BOT_TOKEN` is wrong or was revoked in BotFather. |
| `bot was blocked by the user` | Unblock the bot in Telegram. |
| Claude asks you to sign in again | This happens after you change `BOT_TOKEN` or `PASSWORD`, or after 180 days without use. Select **Connect** and enter the password. |

## Security

- Messages can go only to the `CHAT_ID` you set. Claude can't choose another recipient, and the server can't read your Telegram messages.
- The secrets stay in your Cloudflare account. Claude never receives the bot token.
- Sign-in uses OAuth with PKCE. Only Claude's own callback address and local addresses for Claude Code are accepted.
- There is no database. Access is kept in signed tokens, so you can't sign out one device alone. To sign out all of them, change `PASSWORD`.
- The server doesn't limit password attempts, so use a long, random password.
- Alert text passes through Telegram, and bot chats are not end-to-end encrypted. Don't ask for sensitive data in alerts.

## Other ways to deploy

**Import from GitHub.** Fork this repository. In Cloudflare, open **Workers & Pages**, select **Create application**, import your fork and deploy. Then add the three secrets under **Settings > Variables and Secrets**.

**Command line.**

```sh
git clone https://github.com/puloxtor/claude-telegram-alerts-mcp.git
cd claude-telegram-alerts-mcp
npm install
npx wrangler deploy
npx wrangler secret put BOT_TOKEN
npx wrangler secret put CHAT_ID
npx wrangler secret put PASSWORD
```

## Development

The whole server is one file, [`src/index.js`](src/index.js), without runtime dependencies. Run the tests with `npm test`. To run it on your computer, copy `.dev.vars.example` to `.dev.vars`, fill it in and run `npm run dev`.

## Alternatives

If you need more than simple alerts, look at these projects. They take more work to set up.

- [Beep Me](https://github.com/yannelli/beep-me): SMS, email, Slack and other channels, with replies and routing rules.
- [Telegram Bot MCP](https://github.com/MHDLabs/Telegram-Bot-MCP): 33 tools for media, buttons, albums and channels.
- [Telegram Notification MCP](https://github.com/kstonekuan/telegram-notification-mcp): for Claude Code, with a bearer token.

## License

[MIT](LICENSE). This is an independent project. It is not affiliated with Anthropic, Telegram or Cloudflare.
