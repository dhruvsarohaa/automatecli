# Set up the Cloudflare Tunnel

Time: about 20 minutes, plus up to a day if the domain's nameservers have to move. Cost: ₹0 beyond the domain you already own. Nothing on your PC is opened to the internet: `cloudflared` makes an outbound connection, and the API keeps listening on 127.0.0.1 only.

1. **Put the domain on Cloudflare.** In the Cloudflare dashboard, Add a domain → `dhruvsaroha.space` → Free plan. If Cloudflare shows two nameservers, set them at the registrar where you bought the domain and wait until Cloudflare reports the domain as Active. Skip this if the domain is already active there.
2. **Turn on HTTPS-only.** SSL/TLS → Edge Certificates: enable **Always Use HTTPS** and set **Minimum TLS Version** to 1.2.
3. **Install `cloudflared` on Windows.** In PowerShell: `winget install --id Cloudflare.cloudflared`.
4. **Create the tunnel.** In PowerShell:
   ```
   cloudflared tunnel login
   cloudflared tunnel create automatecli
   cloudflared tunnel route dns automatecli automatecli.dhruvsaroha.space
   ```
   `create` prints a tunnel ID and writes a credentials file under `C:\Users\dsaro\.cloudflared\`. Keep that file private.
5. **Write `C:\Users\dsaro\.cloudflared\config.yml`** with exactly one public hostname and a closing 404 rule, so no other local service can ever be reached through the tunnel:
   ```yaml
   tunnel: automatecli
   credentials-file: C:\Users\dsaro\.cloudflared\<TUNNEL-ID>.json
   ingress:
     - hostname: automatecli.dhruvsaroha.space
       service: http://127.0.0.1:3001
     - service: http_status:404
   ```
6. **Do not start the tunnel yet.** Tell Claude it is ready. Claude starts the hosted API with `HOSTED_PUBLIC_ORIGIN=https://automatecli.dhruvsaroha.space`, then you run `cloudflared tunnel run automatecli`, and Claude runs `node scripts/check-public-exposure.mjs https://automatecli.dhruvsaroha.space`. Every line must read PASS before any account or runner is pointed at the public address.

Optional, still free: Security → WAF → Rate limiting rules, one rule limiting each IP to 100 requests per 10 seconds on `automatecli.dhruvsaroha.space`.
