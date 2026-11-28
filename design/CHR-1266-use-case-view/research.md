# Research: how similar products present use cases, specs and user stories

As of: 2026-11-26, about 15:45 CET. All links checked with curl on 2026-11-26 (HTTP 200, page content matches the keyword). 404s: none.

| Product / source | Pattern | Link |
|---|---|---|
| Linear – Peek | Space on a list entry opens a quick preview, the list stays in place (Quick Look) | https://linear.app/changelog/2019-09-23-improved-peek |
| Linear – Custom Views | Right sidebar with overview and filters per view; peek as the default in lists and boards | https://linear.app/docs/custom-views |
| Jira – Board/Backlog | Clicking a card opens the details in a sidebar on the right instead of a dialog (master-detail) | https://support.atlassian.com/jira-software-cloud/docs/customize-your-view-of-the-board-and-backlog/ |
| Jira – Active Sprint | View and edit work item details next to the board | https://support.atlassian.com/jira-software-cloud/docs/view-and-edit-issue-details-in-an-active-sprint/ |
| Notion – Database views | "Open pages in": side peek (list stays usable on the left), center peek (modal) or full page | https://www.notion.com/help/views-filters-and-sorts |
| Productboard – Feature details | Clicking a feature opens a details sidebar with tabs (Detail, Insights, Health, Portal) | https://support.productboard.com/hc/en-us/articles/360058212333-Add-features-to-your-hierarchy |
| Shortcut – Stories | Story as a dialog: content on the left (description, subtasks, comments), field column on the right | https://www.shortcut.com/help/stories/stories-overview/ |
| Shortcut – Stories Page | Kanban/table with density levels (Title only to Jumbo) for an instant overview on cards | https://www.shortcut.com/help/stories/stories-page/ |
| GitHub Projects | Board/table layouts; items open in a side panel next to the view | https://docs.github.com/en/issues/planning-and-tracking-with-projects/learning-about-projects/about-projects |
| GitHub Projects – Board layout | Cards in columns, fields on the card configurable | https://docs.github.com/en/issues/planning-and-tracking-with-projects/customizing-views-in-your-project/customizing-the-board-layout |
| Kiro – Specs | Spec as three documents: requirements.md (user stories + EARS criteria), design.md, tasks.md with live status | https://kiro.dev/docs/specs/ |
| Kiro – Requirements-First | Phases requirements → design → tasks, the human reviews each phase | https://kiro.dev/docs/specs/feature-specs/requirements-first/ |
| Figma – Dev Mode | Design + inspect panel on the right: values for the selected element alongside | https://help.figma.com/hc/en-us/articles/15023124644247-Guide-to-Dev-Mode-in-Figma |
| Figma – Dev Mode focus view | Open one design in isolation, details/status alongside, "Mark as completed" | https://help.figma.com/hc/en-us/articles/23919923330455-Dev-Mode-focus-view |
| StoriesOnBoard – Story Mapping | Story map: backbone of activities and user steps horizontally, stories below | https://docs.storiesonboard.com/en/articles/14422387-user-story-mapping-101 |
| Aha! Roadmaps – User Story Maps | Journey steps horizontally, epics/features below, personas assignable | https://support.aha.io/aha-roadmaps/support-articles/features/user-story-maps~7444651352110971462 |
| Microsoft – List/details | Pattern docs for master-detail: list on the left, details on the right, stacked on narrow windows | https://learn.microsoft.com/en-us/windows/apps/design/controls/list-details |
| Material 3 – Side sheets | Side sheet for supplementary content next to the main content, modal or fixed | https://m3.material.io/components/side-sheets/overview |
| NN/g – Cards | Cards as an entry point with instant overview, good for scanning, bad with many entries | https://www.nngroup.com/articles/cards-component/ |
| NN/g – Progressive Disclosure | Important first, details on demand | https://www.nngroup.com/articles/progressive-disclosure/ |

## What follows for artisign

- Almost all trackers (Linear, Jira, Notion, Productboard, GitHub) solve "overview + details" with master-detail or side peek. This is familiar, but shows text, not screens.
- Story maps (StoriesOnBoard, Aha!) show the flow horizontally. This fits artisign flows, because every step points to a screen.
- Figma Dev Mode shows design and detail values side by side. artisign already has this as "Show on screens", but separate from the spec view.
- Kiro separates requirements, design and tasks into documents. artisign has use case and screens in one model and can show both in one view.
