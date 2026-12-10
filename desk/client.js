export async function read(path, { signal, payload } = {}) {
  const options = payload === undefined
    ? { signal }
    : { signal, method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(payload) };
  return parse(await fetch('/api/' + path, options));
}

export async function commit(path, payload) {
  const options = {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', 'X-Desk-Request': crypto.randomUUID() },
    body: JSON.stringify(payload),
  };
  let response;
  try {
    response = await fetch('/api/' + path, options);
  } catch (error) {
    if (!(error instanceof TypeError)) throw error;
    response = await fetch('/api/' + path, options);
  }
  return parse(response);
}

async function parse(response) {
  const value = await response.json();
  if (!response.ok) throw Object.assign(new Error(value.message), { code: value.code });
  return value;
}
