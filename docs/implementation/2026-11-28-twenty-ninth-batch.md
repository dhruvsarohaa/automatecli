# Workspace metadata export

Current workspace members can download a versioned JSON file from the hosted console. It contains the selected workspace's projects, runs, artifact metadata, job history, events and audit records. The request uses the current in-memory session. The API authorizes the scope on every request and sends the successful response as a non-cacheable attachment. It omits storage keys and session identifiers. [Hosted export instructions](../../patchrecall/server/hosted/README.md#workspace-data-export)

The export reads all six record collections in one PostgreSQL statement. A concurrency test held a table lock while project and run changes committed together and verified that both exported values came from the same committed state. A separate HTTP test confirmed that an export at the 1,000-record collection limit succeeds and 1,001 records return an error without a partial attachment.

Chromium downloaded and parsed the expected JSON at 1280 px and 390 px, retried a forced service failure, and canceled an unfinished download when the selected workspace changed. The production build passed. The focused PostgreSQL, job, and sensitive API run passed 49 cases, and the HTTP suite passed 17 after the collection-limit case was added. [Desktop export](../../patchrecall/test-results/hosted-console/1280-workspace-data.png) · [Mobile export](../../patchrecall/test-results/hosted-console/390-workspace-data.png)

This work used the ₹0 operating cap. The retention windows are beta proposals. Full tenant archives with artifact bytes, durable deletion, and applying tombstones during restore remain open. [Hosted data lifecycle](../decisions/hosted-data-lifecycle.md)
