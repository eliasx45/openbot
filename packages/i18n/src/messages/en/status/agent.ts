import { defineMessages } from "../../../message";

export const messages = defineMessages("status.agent", {
  "status.agent.mcpSignInPage": "{name} asks you to sign in on `{address}`. [Sign in]({url}), then choose Continue.",
  "status.agent.mcpSignInPageDoneDetail": "The agent tries the request again.",
  "status.agent.mcpSignInPageDecline": "Don't sign in",
  "status.agent.mcpSignInPageDeclineDetail": "The request stops.",
  "status.agent.elicitationMoreOptions": "More choices: {options}. To select one, type it as your answer.",
  "status.agent.claudeWriteOutside":
    "Write {path}, outside the agent's workspace, the shared folder and the temporary folders.",
  "status.agent.contextCleared": "Context cleared. A new chat starts here.",
  "status.agent.instructionsChanged": "Updated its instructions",
  "status.agent.modelSwitchedForLimit": "Usage limit reached. Switched to {model}.",
  "status.agent.modelReturnedAfterLimit": "Usage limit ended. Switched back to {model}.",
  "status.agent.routineSkippedRunOpen": "Skipped: the last run had not finished",
  "status.agent.routineSkippedUsageLimit": "Skipped: usage limit reached",
  "status.agent.modelSwitchedForSpentBalance":
    "{previous} has no credits left. Switched to {model}. To use it again, add credits and then select it.",
  "status.agent.marketplaceSuggested": "Suggested a Marketplace app: {app}.",
  "status.agent.settingShown": "Showed a setting: {setting}.",
  "status.agent.channelMemberAdded": "{agent} added {member} to the channel. {person} asked for it.",
  "status.agent.channelMemberRemoved": "{agent} removed {member} from the channel. {person} asked for it.",
  "status.agent.channelInstructionsChanged": "{agent} changed the channel instructions. {person} asked for it.",
  "status.agent.channelRoutineCreated": "{agent} created the routine {routine}. {person} asked for it.",
  "status.agent.channelRoutineUpdated": "{agent} changed the routine {routine}. {person} asked for it.",
  "status.agent.channelRoutineDeleted": "{agent} deleted the routine {routine}. {person} asked for it.",
  "status.agent.channelTaskCancelled": "{agent} cancelled the task “{task}” and its subtasks. {person} asked for it.",
  "status.agent.screenCaptureScreen": "Capture the main screen and send the image to the agent's model.",
  "status.agent.screenCaptureChannel":
    "The image shows in the channel {channel}, and each member of this server who reads the channel can see it.",
  "status.agent.screenCapturePermissionNext": "macOS can then ask you to allow Screen Recording for OpenBot.",
  "status.agent.screenCaptureDisplay": "Capture the display {name} and send the image to the agent's model.",
  "status.agent.screenCaptureWindow": "Capture the window {name} and send the image to the agent's model.",
  "status.agent.screenCaptureRegion":
    "Capture the screen area at {x}, {y}, {width} × {height} points and send the image to the agent's model.",
  "status.agent.vaultCardFill":
    "Fill the saved card {card} on {site}. After you approve, agents can fill this card on this site with no approval. Remove the site in Server settings > Vault.",
  "status.agent.reportProblem":
    "This becomes a public GitHub issue, with the app version and your system. Your name is not shown.",
  "status.agent.reportPhoneProblem":
    "This becomes a public GitHub issue, with the app version, your system, and the version, system and support log of your phone. Your name is not shown.",
  "status.agent.sendIdea": "This becomes a public GitHub issue. Your name is not shown.",
  "status.agent.feedbackRecentErrors": "Recent errors in the chat:",
  "status.agent.feedbackSameAs": "Adds to issue #{issue}",
  "status.agent.feedbackSent": "Sent to the OpenBot team: {title}",
  "status.agent.feedbackWithdrawn": "Removed from GitHub: {title}",
  "status.agent.feedbackWithdrawCommand": "Remove report #{issue} from GitHub",
  "status.agent.feedbackWithdrawReason":
    "Everyone loses access to this report on GitHub. You cannot undo this. To fix it, the agent can send a corrected report.",
  "status.agent.feedbackWithdrawing": "Removing your report from GitHub…",
  "status.agent.serverInstallCommand":
    "Make a one-time command that installs OpenBot on another computer as the server {name} and signs it in to your account. The agent runs it there.",
  "status.agent.serverInstallCard": "Install command for the server {name}",
  "status.agent.browserProfileNamed":
    "Move {agents} to the browser profile {profile}. They get its sign-ins and cookies. Their open tabs close.",
  "status.agent.commitCoAuthorOff": "Stop adding OpenBot as a co-author to the commits of all agents.",
  "status.agent.commitCoAuthorOn": "Add OpenBot as a co-author to the commits of all agents again.",
  "status.agent.browserProfileNew":
    "Make the new browser profile {profile} and move {agents} to it. It has no sign-ins. Their open tabs close.",
  "status.agent.browserProfileShared":
    "Move {agents} to the shared browser profile. They get its sign-ins and cookies. Their open tabs close.",
  "status.agent.browserProfileOwn": "Give {agents} each a browser profile of its own. Their open tabs close.",
  "status.agent.feedbackSending": "Sending your feedback to the OpenBot team…",
  "status.agent.workflowDelete": "Delete the workflow {title} with its runs and versions. Its open steps stop.",
  "status.agent.deleteAgents": "Delete {agents} with their chats and files. You cannot undo this.",
  "status.agent.vaultCardFillFrames": "The card fields are in frames from {origins}.",
  "status.agent.linkCardFill":
    "Fill the one-time Link card {card} on {site}. You approved this payment in Link for {merchant}.",
  "status.agent.screenCaptureProgress": "Asking to capture the screen…",
  "status.agent.screenCaptureReviewing": "Reviewing the screen capture…",
  "status.agent.browserOpening": "Opening a web page…",
  "status.agent.browserReading": "Reading the web page…",
  "status.agent.browserClicking": "Clicking on the web page…",
  "status.agent.browserTyping": "Typing on the web page…",
  "status.agent.browserActing": "Using the web page…",
  "status.agent.browserReviewing": "Reviewing the web page…",
  "status.agent.memoriesSearching": "Searching its memories…",
  "status.agent.chatsSearching": "Searching its past chats…",
  "status.agent.memoriesSearched": {
    one: "Searched its memories: {count} found",
    other: "Searched its memories: {count} found",
  },
  "status.agent.memoriesUpdating": "Updating its memories…",
  "status.agent.skillUsing": "Using the skill {name}…",
  "status.agent.backdropSetting": "Changing the backdrop…",
  "status.agent.skillReading": "Reading a skill…",
  "status.agent.toolStepFailed": "A tool step failed; reviewing the result and deciding what to try next…",
  "status.agent.toolResultReviewing": "Reviewing the latest tool result…",
  "status.agent.sourcesSearching": "Searching for current information…",
  "status.agent.sourcesReviewing": "Reviewing the sources and information I found…",
  "status.agent.informationGathering": "Gathering the relevant information…",
  "status.agent.informationReviewing": "Reviewing the information I gathered…",
  "status.agent.workChecking": "Checking the work…",
  "status.agent.workReviewing": "Reviewing the verification results…",
  "status.agent.changesMaking": "Making the requested changes…",
  "status.agent.changesReviewing": "Reviewing the changes I made…",
  "status.agent.agentCoordinating": "Coordinating with another agent…",
  "status.agent.agentResponseReviewing": "Reviewing the other agent’s response…",
  "status.agent.commandRunningUnnamed": "Running a command…",
  "status.agent.toolStepWorking": "Working through the next tool-assisted step…",
  "status.agent.webSearching": "Searching the web for “{query}”…",
  "status.agent.urlFetching": "Visiting {host}…",
  "status.agent.fileReading": "Reading the file {name}…",
  "status.agent.filesReading": "Reading files…",
  "status.agent.filesListing": "Looking through the folder {path}…",
  "status.agent.filesLooking": "Looking through files…",
  "status.agent.textSearching": "Searching for “{query}”…",
  "status.agent.filesSearchingText": "Searching the files…",
  "status.agent.folderSizesMeasuring": "Measuring folder sizes…",
  "status.agent.diskSpaceChecking": "Checking free disk space…",
  "status.agent.processesChecking": "Checking running processes…",
  "status.agent.gitChecking": "Checking the Git repository…",
  "status.agent.commandRunning": "Running the {program} command…",
  "status.agent.memoryChanges": "Memory: {saved} saved, {updated} updated, {forgotten} forgotten.",
  "status.agent.memoryChangesWithConflicts":
    "Memory: {saved} saved, {updated} updated, {forgotten} forgotten, {notChanged} not changed because another thread changed it first.",
  "status.agent.mcpServerAdd":
    "Add the MCP server {name}: {target}. Every agent on this server gets its tools. OpenBot connects to it to test it.",
  "status.agent.mcpServerChange":
    "Change the MCP server {name} to {target}. Every agent on this server gets its tools. OpenBot connects to it to test it.",
  "status.agent.mcpServerHeaders": "It also changes these headers: {names}.",
  "status.agent.mcpServerEnable": "Turn on the MCP server {name} for every agent on this server.",
  "status.agent.mcpServerDisable": "Turn off the MCP server {name} for every agent on this server.",
  "status.agent.mcpServerRemove": "Remove the MCP server {name} and its sign-in from every agent on this server.",
  "status.agent.mcpToolCall": "Run the tool {tool} of the MCP server {name}.",
  "status.agent.mcpSignInRequested": "The MCP server {name} needs a sign-in. Sign in from Marketplace, Apps, {name}.",
  "status.agent.uiBlockClosedByMessage": "Closed by a new message",
  "status.agent.vaultAdded": "Saved to Vault: {name}",
  "status.agent.vaultUpdated": "Changed in Vault: {name}",
  "status.agent.vaultDeleted": "Deleted from Vault: {name}",
  "status.agent.vaultSave": "Save to Vault",
  "status.agent.apiKeyScope.label": "Save for",
  "status.agent.apiKeyScope.vault": "All agents (Vault)",
  "status.agent.apiKeyScope.agent": "Only this agent",
  "status.agent.vaultExpiryHint": "MM/YY",
  "status.agent.vaultField.website": "Website",
  "status.agent.vaultField.username": "Username or email",
  "status.agent.vaultField.password": "Password",
  "status.agent.vaultField.label": "Label",
  "status.agent.vaultField.nameOnCard": "Name on card",
  "status.agent.vaultField.number": "Card number",
  "status.agent.vaultField.expiry": "Expiry",
  "status.agent.vaultField.securityCode": "Security code",
  "status.agent.vaultField.fullName": "Full name",
  "status.agent.vaultField.address": "Address",
  "status.agent.vaultField.address2": "Address line 2",
  "status.agent.vaultField.city": "City",
  "status.agent.vaultField.region": "State or region",
  "status.agent.vaultField.postalCode": "ZIP or postal code",
  "status.agent.vaultField.country": "Country code",
  "status.agent.vaultField.phone": "Phone",
  "status.agent.vaultField.email": "Email address",
  "status.agent.nextStepContinues": "The agent stopped before its next step. It continues ({current} of {limit}).",
  "status.agent.planContinues": "The plan has open steps. The agent continues ({current} of {limit}).",
  "status.agent.planStopped": "The agent stopped with open steps in its plan. Send a message to continue.",
  "status.agent.compactionContinues":
    "The connection stopped while the agent compacted its context. The agent continues.",
  "status.agent.providerExitContinues": "The agent stopped before it finished its answer. The agent continues.",
  "status.agent.branchTitle": "Branched chat",
  // Fork: goal mode (docs/fork/FEATURES.md, "/goal").
  "status.agent.goalTurn": "🎯 Goal turn {current} of {limit}: {next}",
  "status.agent.goalTurnNoStep": "🎯 Goal turn {current} of {limit}.",
  "status.agent.goalResumed": "🎯 Goal resumed (turn {current} of {limit}): {goal}",
  "status.agent.goalReplaced": "🎯 Goal replaced: {goal}",
  "status.agent.goalWaits": "🎯 Goal waits: {detail}",
  "status.agent.goalNeedsYou": "🎯 Goal needs you: {detail}",
  "status.agent.goalFailedTurn": "🎯 Goal paused: the turn failed. Send a message or /goal continue to go on.",
  "status.agent.goalCompleted": "✅ Goal completed: {detail}",
  "status.agent.goalStopped": "⏹ Goal stopped.",
  "status.agent.goalLimit": "⏸ Goal paused after {limit} turns. Send /goal continue for {limit} more.",
  "status.agent.goalBlocked": "⛔ Goal blocked: {detail}",
  // Fork: agents continue after a restart (docs/fork/FEATURES.md, "Agents continue after a restart").
  "status.agent.restartResumeWait": "🔄 Resumes after the OpenBot restart in a few seconds. Cancel keeps it stopped.",
  "status.agent.restartResumeNotReady":
    "🔄 Not resumed after the restart: {provider} was not ready. Send a message to go on.",
  "status.agent.restartResumeSessionGone":
    "🔄 Not resumed after the restart: the provider session is gone. Send a message to go on.",
  "status.agent.restartResumeFailed": "🔄 Not resumed after the restart: the wake could not be queued.",
  // Fork: a background subagent stopped while OpenBot ran (docs/fork/FEATURES.md, "Stopped subagents continue").
  "status.agent.subagentResumeWait":
    "🔄 A background subagent stopped when its Claude process ended. The agent continues it in a few seconds. Cancel keeps it stopped.",
  "status.agent.subagentResumeTookOver":
    "⏹ Background subagent “{title}” stopped when its Claude process ended. It was not continued, because a new message came first. Write “continue the subagent” to continue it.",
  "status.agent.subagentResumeSessionChanged":
    "⏹ Background subagent “{title}” stopped when its Claude process ended. It cannot be continued: the chat now has a new provider session. Start it again if you need it.",
  "status.agent.subagentResumeLimit":
    "⏹ Background subagent “{title}” stopped when its Claude process ended. It was not continued: subagents of this agent stopped {count} times in the last hour. Write “continue the subagent” to continue it.",
  "status.agent.subagentResumeNotReady":
    "⏹ Background subagent “{title}” stopped when its Claude process ended. It was not continued: {provider} did not start again in time. Write “continue the subagent” to continue it.",
  "status.agent.subagentResumeOff":
    "⏹ Background subagent “{title}” stopped when its Claude process ended. It was not continued, because /autoresume is off.",
  // Fork: the same lines for a provider other than Claude, such as Antigravity (docs/fork/FEATURES.md #92).
  "status.agent.processSubagentResumeWait":
    "🔄 A background subagent stopped when its {provider} process ended. The agent is told in a few seconds. Cancel keeps it stopped.",
  "status.agent.processSubagentResumeTookOver":
    "⏹ Background subagent “{title}” stopped when its {provider} process ended. The agent was not told, because a new message came first. Write “continue the subagent” to continue it.",
  "status.agent.processSubagentResumeLimit":
    "⏹ Background subagent “{title}” stopped when its {provider} process ended. The agent was not told: subagents of this agent stopped {count} times in the last hour. Write “continue the subagent” to continue it.",
  "status.agent.processSubagentResumeNotReady":
    "⏹ Background subagent “{title}” stopped when its {provider} process ended. The agent was not told: {provider} did not start again in time. Write “continue the subagent” to continue it.",
  "status.agent.processSubagentResumeOff":
    "⏹ Background subagent “{title}” stopped when its {provider} process ended. The agent was not told, because /autoresume is off.",
  // Fork: a refresh waits for background subagents (docs/fork/FEATURES.md #92).
  "status.agent.refreshWaitsMcp": {
    one: "⏳ The MCP change applies when its subagent finishes (at the latest in {minutes} min).",
    other: "⏳ The MCP change applies when its {count} subagents finish (at the latest in {minutes} min).",
  },
  "status.agent.refreshWaitsSettings": {
    one: "⏳ The settings change applies when its subagent finishes (at the latest in {minutes} min).",
    other: "⏳ The settings change applies when its {count} subagents finish (at the latest in {minutes} min).",
  },
  // Fork (#142): a Claude session holds the refresh with no time limit, until its subagents end.
  "status.agent.refreshWaitsMcpUntilDone": {
    one: "⏳ The MCP change applies when its background subagent finishes.",
    other: "⏳ The MCP change applies when its {count} background subagents finish.",
  },
  "status.agent.refreshWaitsSettingsUntilDone": {
    one: "⏳ The settings change applies when its background subagent finishes.",
    other: "⏳ The settings change applies when its {count} background subagents finish.",
  },
  "status.agent.importedChatTitle": "Imported chat",
  "status.agent.takeoverLateCompleted":
    "I finished the browser takeover in tab {tabId}. Take a fresh snapshot and continue.",
  "status.agent.takeoverLateCancelled":
    "I cancelled the browser takeover in tab {tabId}. Do not try it again until I ask.",
});
