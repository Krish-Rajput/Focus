const express = require('express');
const path = require('path');
const apiHandler = require('./api/index');

const app = express();
const PORT = process.env.PORT || 3000;

app.use(express.json({ limit: '15mb' }));
app.use(express.static(path.join(__dirname, 'public')));

app.all('/api/*', (req, res) => apiHandler(req, res));

app.get('*', (req, res) => {
  res.sendFile(path.join(__dirname, 'public', 'index.html'));
});

app.listen(PORT, () => {
  console.log(`Flocus Clone running on http://localhost:${PORT}`);
});
