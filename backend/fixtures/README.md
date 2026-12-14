# Controlled regression fixtures

The Day 25 fixtures contain only the synthetic cache/retention scenarios needed
by the conversational-RAG regression suite: exact user questions, domain memory
states, extraction proposals, and public synthetic corpus spans. They replace
runtime reads of private QA archives so the tests work in a fresh checkout.

The 13 memory turns retain the 21 proposal attempts and seven originally rejected
turns. The original EN/RU scenario wording and existing test assertions are
unchanged. Memory snapshots retain unrelated facts and historical state for
non-mutation assertions. Only pending clarification is retained from extraction
context because that is the part consumed by the mapper replay. RAG fixtures
retain the six tested contextual questions, their memory context and evidence.

These are selected test inputs, not raw request/response recordings. Transport
payloads, credentials, machine configuration, execution logs, screenshot files
and private benchmark exports are not included. Original evidence remains local
and is not rewritten by the extraction process.

The D26-O01 fixture is the captured synthetic replay proposal, not the unavailable
original failure. The experiment helper supplies synthetic data for disposable
SQLite tests. None of these fixtures execute a live provider.
