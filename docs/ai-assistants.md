# Using BizBooks from AI assistants

People can ask an assistant such as Claude or ChatGPT to make an invoice, quote,
sales order, purchase order or bill. The assistant talks to BizBooks over MCP
(Model Context Protocol) after the person signs in and allows it.

## Before anyone can use it

1. The superadmin turns on **Connect AI apps (ChatGPT, Claude, Gemini)** for the
   account (Users & Access). It is off by default. Superadmin accounts cannot connect.
2. The person also needs their normal page permissions. Creating a draft invoice
   needs "create" on Invoices, and so on. Team members get no more than their role
   and the organisation owner allow.

The server address is `https://<backend host>/mcp`. It is shown, with a copy
button, on **Settings > Connected Apps**.

## How a person connects

Availability of custom apps is set by each company and changes often. The notes
below were checked on 18 December 2026.

| Assistant | Who can add it today | Steps |
| --- | --- | --- |
| Claude (web, desktop, mobile) | All plans; Free allows one custom connector | Settings > Connectors > Add custom connector, paste the address, Connect |
| Claude Code | Anyone with it | `claude mcp add --transport http bizbooks <address>`, then `/mcp` |
| ChatGPT | Business, Enterprise and Edu workspaces | An admin turns on developer mode and adds the address under Apps. Ordinary users need BizBooks listed in the ChatGPT plugin directory |
| Gemini app | Personal accounts, 18+, United States, English | Add a custom app with the address. Wider use needs Google's Connected Apps programme |
| Gemini CLI | Anyone with it | `gemini mcp add --transport http bizbooks <address>`, then `/mcp auth bizbooks` |
| Antigravity | Anyone with it | Add the address as an MCP server |

In every case the assistant opens BizBooks in a browser. The person signs in as
usual, picks one organisation and either **read only** or **read and create
drafts**, then chooses Allow.

Then ask, for example: "Make a draft invoice for Acme for 2 website designs."

## What an assistant can and cannot do

- Can: read business details; search customers, vendors and items; open and list
  invoices, quotes, sales orders, purchase orders and bills; create each of the
  five as a **draft**.
- Cannot: create customers, vendors or items; send email; take or record
  payments; edit or delete; change settings.
- The same request repeated within 10 minutes does not create a second document.
- Every document made this way is in the audit trail as "via <app name>".
- Masked personal data stays masked.

## Disconnecting

**Settings > Connected Apps > Disconnect.** An organisation owner also sees and
can disconnect their team's apps. A connection also ends when the person changes
their password, is removed from the team or deactivated, when the superadmin
turns the permission off, or after 60 days without use.

## Settings (environment variables)

| Name | Meaning |
| --- | --- |
| `PUBLIC_API_URL` | Public https address of the backend. On Render it is not needed: `RENDER_EXTERNAL_URL` is used. Set it for a custom domain. In production, without either, sign-in for apps answers 503 |
| `FRONTEND_URL` | The website. The first non-wildcard entry hosts the consent page |
| `AI_CONNECT_REDIRECTS` | Extra sign-in return addresses, comma separated, for an app not already known |
| `AI_RATE_LIMIT_MAX` | Requests a minute per connection (default 60) |

Needs Node 20 or newer.

## Listing BizBooks in the directories

Not done. Each company's listing has to be submitted by the account owner:
Claude (claude.ai/directory/manage), ChatGPT (plugin directory, with identity
verification, a reviewer account that needs no emailed code, and a demo video)
and Google (Connected Apps programme). Each asks for privacy, terms and support
links.

## Not verified

Sign-in has been run with the official MCP client library against a local
server, not yet with Claude, ChatGPT or Gemini themselves. The Gemini app's
sign-in return address is assumed to be on `gemini.google.com`; if Gemini is
refused, add the address it shows to `AI_CONNECT_REDIRECTS`.
