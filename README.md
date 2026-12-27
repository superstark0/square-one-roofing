# Square One Roofing

A phone game about starting a roofing company in Lancaster County. Runs on Cloudflare's free plan.

- `index.html` is the game.
- `worker.js` serves it, keeps saves and runs the high score lists.
- `wrangler.jsonc` and `package.json` tell Cloudflare how to run it.

To deploy, import this repository in Cloudflare under Workers & Pages and name the project `square-one-roofing`.

To remove a score, add a secret named `ADMIN_KEY` in the Worker's settings, then open `/admin` on your site. Any user name works, and the password is that secret.
