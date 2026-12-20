# Repository tabs

The tab component lives in `app/src/ui/repository-tabs.tsx`. Keep its styles in `app/styles/ui/_repository-tabs.scss`. After upstream updates check the mount in `app.tsx`, the provider in `ui/index.tsx` and the import in `styles/desktop.scss`.

## Open-tab actions

The renderer provides Desktop's dispatcher through TabActionsContext in `ui/index.tsx`. Keep the split button in `tab-actions.tsx` and batch behavior in `tab-sync.ts`. The batch takes a snapshot of open tabs, refreshes each repository, and delegates network operations to Desktop. A fetch request can resolve even when Desktop handles a failure or skips a busy repository. Check Desktop's error dialog and the dropdown results.

Run `npm run test:unit -- app/test/unit/ui/tab-sync-test.ts` to exercise the batch without network traffic.

## Tab appearance

The renderer reads existing tab appearance values in `settings.ts`. The first allowed value for each property is the default. No preferences are written.
