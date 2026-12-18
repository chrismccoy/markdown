const TOKEN_RE =
  /name="_csrf" value="([^"]+)"|name="csrf-token" content="([^"]+)"/;

const csrfFrom = async (agent, path) => {
  const res = await agent.get(path);
  const match = TOKEN_RE.exec(res.text);
  if (!match)
    throw new Error(`No CSRF token on ${path} (status ${res.status})`);
  return match[1] ?? match[2];
};

const login = async (agent, { username = "admin", password = "pw" } = {}) => {
  const _csrf = await csrfFrom(agent, "/admin/login");
  return agent
    .post("/admin/login")
    .type("form")
    .send({ username, password, _csrf });
};

module.exports = { csrfFrom, login };
