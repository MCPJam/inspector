---
"@mcpjam/sdk": minor
"@mcpjam/cli": minor
"@mcpjam/inspector": patch
---

Write session exports into your organization's own bucket: S3 or an S3-compatible store, Google Cloud Storage, or Azure Blob. Organizations with export destinations can manage them through `/organizations/{organizationId}/export-destinations`, the SDK's `list_export_destinations`, `get_export_destination`, `create_export_destination`, `update_export_destination`, `delete_export_destination` and `test_export_destination`, and `mcpjam cloud export-destinations`. Credentials are write-only: the CLI reads them from `--credentials-file` or `--credentials-env`, and no call returns them. Pass `destinationId` to `request_session_export`, or `--destination` to `mcpjam cloud sessions export`, to write an export into a destination; its status then lists the object keys and the manifest key instead of download links. Switching a destination off works even without the feature.
