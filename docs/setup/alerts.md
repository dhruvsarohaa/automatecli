# Set up alerts (optional)

Time: 5 minutes. Cost: ₹0. Pick one destination and keep its URL private, because anyone with it can post to that channel.

- **Discord:** Server settings → Integrations → Webhooks → New Webhook, choose a private channel, Copy Webhook URL.
- **Slack:** create an app with Incoming Webhooks enabled and add a webhook to a private channel.
- **ntfy:** install the ntfy phone app and subscribe to a long, unguessable topic such as `automatecli-dhruv-<random words>`. The URL is `https://ntfy.sh/<topic>`.

Do not paste the URL into chat. Claude will tell you where to put it as `HOSTED_ALERT_WEBHOOK_URL` in the local service configuration. The format is detected from the address. Alerts contain only the event name, level and counters, at most one repeat of the same condition per ten minutes (a changed condition is sent at once) and thirty alerts an hour.
