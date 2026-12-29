module.exports = async (req, res) => {
  const qs = new URLSearchParams(req.query).toString();
  const r = await fetch(
    `https://earning-app-backend.vercel.app/api/postback?${qs}`
  );
  const text = await r.text();
  res.status(r.status).send(text);
};
