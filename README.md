# Markdown

A lightweight server for sharing markdown snippets. Write your markdown, get a shareable link, and let it expire on its own.

## Features

- Drag and drop or browse to upload markdown files
- Paste raw markdown directly in the browser
- Every paste gets a unique permalink
- Rendered markdown preview out of the box
- Raw text endpoint for every paste
- Pastes automatically expire after one year
- Expired pastes are cleaned up in the background

## Admin Tools

- Signs the site owner in at `/admin` with a username and password set in `.env`
- Lists every paste, newest first, with 20 pastes per page and previous and next page links
- Shows each paste's link code, number of lines, size, time left before it expires, and creation date
- Marks pastes that have already expired in red
- Opens any paste in a new tab from the list
- Deletes a paste after a second confirming click, with a cancel option
- Deletes every paste at once with Trash all in the header, after a second click on "Delete all N?", with a cancel option
- Limits admin sign in attempts to 10 every 15 minutes from the same connection
- Protects every admin form and action against requests forged by other websites

## Limiting the Admin Area by IP Address

Set `ADMIN_ALLOWED_IPS` to a comma-separated list of IPv4 or IPv6 addresses and ranges to restrict the admin sign in, dashboard, and delete actions to those addresses. Anyone else gets an "Access denied" page. The rest of the site stays public. Leave it unset to allow everyone.

```
ADMIN_ALLOWED_IPS=203.0.113.4, 192.168.1.0/24, 2001:db8::/32, ::1, 127.0.0.1
```

`TRUST_PROXY` must also be set when you use a list, otherwise the app only sees the proxy's address and refuses to start. This is only safe behind a proxy that overwrites `X-Forwarded-For` rather than passing the visitor's own value through. If the proxy does not, visitors can fake an allowed address.

To reach the admin area through an SSH tunnel, add `127.0.0.1, ::1` to the list.
