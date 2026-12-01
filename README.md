# GraphTree

An Obsidian plugin that automatically mirrors your vault's folder hierarchy in Graph View using **Folder Notes** and bottom-up YAML frontmatter links (`up`) — without ever modifying the body of your notes.

## Features (v1)

- **Automatic Folder Notes:** Creating a valid folder `projects/backend/` automatically creates its index note `projects/backend/backend.md`.
- **Bottom-Up Hierarchy via YAML (`up`):**
  - Nested Folder Notes link up to their parent Folder Note (`up: "[[projects/projects|projects]]"`). Top-level Folder Notes have no `up` property.
  - Markdown notes created in or moved into a valid folder automatically get `up` pointing to their immediate folder's Folder Note.
  - Moving a note to the vault root (`/`) removes its `up` property while preserving all other YAML properties and note body.
  - Uses unambiguous vault-relative links with clean aliases (`[[projectA/docs/docs|docs]]`) so homonymous folders across branches never collide in Graph View.
- **Rename & Move Sync:**
  - Renaming a folder automatically renames its Folder Note via `fileManager.renameFile()` and reconciles `up` links across the subtree (even when Obsidian's *Automatically update internal links* is disabled).
  - Manually renaming or moving a Folder Note away from its folder is automatically reverted with a notice, keeping the folder/index invariant intact.
- **Delete Protection:** Deleting a Folder Note while its folder still exists opens a confirmation modal allowing you to either recreate the index (preserving the folder) or trash the entire folder. Deleting a folder directly works normally with no modal.
- **Ignored Folders:** `.obsidian/`, `.git/`, and `.trash/` are always ignored, plus any custom folders configured in settings (including all subfolders, with strict non-intervention).
- **Concurrency Safe:** Listeners register only after `workspace.onLayoutReady()` and batch rapid vault changes (such as OS folder pastes) through a serialized 200ms debounced queue in topological order.

### Deferred to v2
- Non-Markdown attachments (PDFs, images, binaries).
- Vault-root (`/`) note linking.
- On-demand full-vault reconciliation command for pre-existing vaults.

## Development & Local Installation

```bash
npm install
npm run typecheck
npm test
npm run build
```

To test the plugin in an Obsidian vault:
1. Create `<your-vault>/.obsidian/plugins/graphtree/`.
2. Copy the compiled `main.js` and `manifest.json` into that directory.
3. Enable **GraphTree** under *Settings → Community Plugins*.

## Architecture & Specifications

Project documentation lives in `docs/`:
- [Project Status & ADRs](docs/STATUS.md)
- [Spec 01: Linking Rules (v1)](docs/specs/01-linking-rules.md)

## License

MIT
