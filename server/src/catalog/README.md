# Shipped action catalog

Each file here default-exports `defineModule({ id: 'M01', name, description, actions })`.
The registry loads every `*.ts` / `*.js` file in this directory at startup. No core edit is needed.
Test-only modules belong in `server/test/fixtures/`, never here.
