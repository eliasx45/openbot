### Fixed

- On Android, a server that you no longer use for the agent card on the lock screen now gets the
  request to stop its updates also when it was offline for more than 12 hours. Before, that server could
  change the card to "Not current".
- On Android, the agent card on the lock screen no longer shows "Not current" right after the app
  updated it in the background. Before, this could happen when the app was in the background for more
  than 5 minutes.
