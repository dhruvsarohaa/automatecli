# Hosted console design

Package 6.1 starts with an authenticated workspace console. IBM Plex Sans carries workspace names, tasks and actions. IBM Plex Mono carries timestamps and evidence identifiers. The palette uses the existing charcoal, neutral and verification tokens. Green signifies a verified candidate or a connected runner. Amber signals that someone needs to act. Text labels carry the same information as color.

## Workspace and run history

```text
AutomateCLI / Hosted                       Workspace [ Studio A  v ]   Disconnect
───────────────────────────────────────────────────────────────────────────────
Studio A                                                     [ Refresh ]
Owner

Projects                  Runs                                  Runner devices
┌──────────────────────┐   Payments                              Build laptop
│ Payments           › │   ───────────────────────────────────   Online
│ Storefront           │   Repair payment validation       ›
└──────────────────────┘   Scope and latest attempt              Backup laptop
                           Local runner                         Offline
                           Awaiting local approval
```

On a narrow screen the workspace selector spans the header and the project list, run history and devices appear in reading order. The selected project and run remain visible as headings. Switching scope replaces the old view immediately with the new scope's loading state. Buttons have short press feedback and respect reduced motion. Selection, keyboard focus and status remain understandable without transitions.

| State | What the console shows |
| --- | --- |
| Disconnected | An access form for a current operator-issued provider session token. The browser holds the token in memory for the open console. |
| No current memberships | A message explaining that the account has no accessible workspaces and an action to refresh access. |
| Loading | The selected scope and a loading status while its previous records are hidden. |
| Empty | A specific message for missing projects, runs, attempts or devices. |
| Partial | A device panel can show enrollment unavailable while project and run data load normally. |
| Device offline | The last reported contact and the current connection state. |
| Model unable to run | Separate labels for a busy model, an unavailable model and a failed task. |
| Candidate ready | The local approval status. A hosted verification label appears only with the API's affirmative verification status. |
| Revoked or expired | Clear affected workspace records. An expired provider session returns the console to the access form. |

Workspace owners can open a device pairing form in the runner pane. Entering a label and requesting a pairing code shows the one-use code and expiry in the same pane. Closing the form, switching scope or disconnecting removes the code from the view. The device list refreshes to show the pending enrollment.

The confirmation shows the launcher's exact registration command and the workspace ID the runner asks the user to confirm. The user enters both the pairing code and the workspace ID at the runner prompts. The command and the two values stack in that order on narrow screens. After registration the owner can refresh the device list to see the connected runner.

## Execution and approval interactions

A runner can register a locally staged task as a hosted draft. Its execution panel opens a review of the approved device, source alias and SHA, loopback model, sharing policy, and runtime limit. A writer queues the reviewed configuration with a separate action. Pending, missing configuration, permission loss, changed configuration, and queued states use the existing IBM Plex typography, charcoal surfaces and status accents. The review stacks below the run on narrow screens.

For verified shared evidence, writers can open a publication panel beneath the execution receipt. The panel starts with repository access, draft action and editable title and body. A server preview replaces the editable fields with the repository and refs, exact candidate and tree, draft text and expiry. The approval button sits below those fields. The panel uses the existing charcoal surfaces, IBM Plex Sans for actions and IBM Plex Mono for refs and identities. It stacks on narrow screens. Approval displays a durable operation ID and its reported status. A stale or uncertain approval clears the preview and reloads operation history before another attempt.

The run creation view will put the execution location beside the approved source and model destination. Choosing **Your device** will show the paired runner, local alias and model before submitting. Choosing **Cloud** will show the repository grant, destination and usage reservation. Options unavailable under workspace policy will be visibly unavailable before submission.

The run detail will retain the requested task, execution status and evidence on the same screen. Publication approval will show the repository, target branch, exact candidate SHA and draft description in an explicit preview. Local apply will point the user to the runner that holds the evidence. The current console establishes access and inspection without enabling cloud or paid execution.

## Usage and budget

The workspace header leads into a collapsed **Usage and budget** section for writers. Expanding it shows the tenant's lifetime limit and the selected workspace's settled charges, open reservations, and outstanding maximum exposure. Customer-funded receipts have their own line because the ledger records activity while the customer's provider controls the invoice. The local execution review lists its platform charge next to runtime and sharing.

The usage section uses IBM Plex Sans labels and IBM Plex Mono amounts on the existing charcoal surface. Desktop aligns labels and amounts in a compact ledger. Mobile lets values wrap in the same reading order. The native disclosure works from the keyboard and expands without animation. Loading replaces any old figures when the scope or refreshed session changes. An unavailable ledger shows a scoped error while the rest of the workspace can load. The local execution review also shows settled charges, unused reservations and the maximum unresolved platform cost.

## Workspace data

Place **Workspace data** below usage as a compact native disclosure. The open panel names the current workspace export, lists the records in the JSON file, and gives one download action. It uses the existing charcoal surface, IBM Plex type and warning color. The action wraps below the description on a phone. While the download is pending, the control keeps focus and shows progress. A scope change closes the panel and cancels an unfinished download. Failure keeps the panel open for retry, and membership or session loss follows the existing access recovery flow.

Workspace owners see a second action, **Download workspace archive**. Its description distinguishes the confirmed artifact files and checksum manifest in the ZIP. Both actions share the disclosure's pending and retry feedback. The two controls can stack at narrow widths. The metadata action remains available to members and viewers.

## Run support details

Each execution receipt has a quiet **Download support details** action. It uses IBM Plex Sans and the existing charcoal controls. The button retains focus while building the JSON. It stacks below the execution status on narrow screens. A status message confirms that the download started, and service errors allow a retry. The file contains only the run and job identifiers, timestamps and fixed diagnostic codes.

The owner-only deletion action sits below the export actions, inside **Workspace data**. Opening it reveals a labeled confirmation field and moves keyboard focus there. The owner types the workspace name, then separately confirms the request. The form uses the same IBM Plex typography and charcoal surface, with the danger color reserved for confirmation. Cancellation closes the form and returns focus to its trigger. After a successful request, the workspace disappears from the selector and the console shows a receipt with **Purge pending**.
