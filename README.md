# Flocus Clone — GitHub & Vercel Ready

## Deploy to Vercel (Recommended)
1. Push this folder to a GitHub repository:
   ```bash
   git init
   git add .
   git commit -m "Initial commit: Flocus clone with Admin Panel"
   git branch -M main
   git remote add origin https://github.com/<your-username>/<your-repo>.git
   git push -u origin main
   ```
2. Go to [vercel.com/new](https://vercel.com/new), import your GitHub repo, and click **Deploy**.
   - `vercel.json` automatically routes `/api/*` to `api/index.js` and all frontend routes to `public/index.html`.
   - Or deploy directly from CLI: `npx vercel --prod`.

## Run Locally (Node.js)
```bash
npm install
npm start
# Open http://localhost:3000
```

## Deploy with Docker
```bash
docker build -t flocus-clone .
docker run -p 3000:3000 -v $(pwd)/data:/app/data flocus-clone
```
