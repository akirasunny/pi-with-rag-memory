# Reporting a vulnerability

Email [pimemory2027@gmail.com](mailto:pimemory2027@gmail.com) privately with a subject beginning with `[pi-with-rag-memory security]`. Please keep sensitive details out of public issues and pull requests.

Include the affected commit or version, operating system, Node or Python version, a minimal reproduction using synthetic data, and the impact you observed. Redact secrets, emails, local paths, approval records and private source material. Do not attach a live memory bundle, database or index.

## Local data and trust

- Build indexes yourself from a known corpus. The [BM25 loader](rag/rag/hybrid.py) reads Python pickle data. Only open stores you control. See the [Python pickle warning](https://docs.python.org/3/library/pickle.html).
- Keep credentials outside the checkout. Model-enabled runs may send prompts, recalled facts and retrieved passages to the selected provider. Use the scripted status walkthrough and retrieval-only examples for local checks.
- Review commands and write targets before approving them. Use disposable workspaces for unfamiliar projects. The bundled login and bug-fix fixtures contain intentionally simplified authentication examples.
