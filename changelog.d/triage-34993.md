### Fixed

- A Pi agent on a custom provider now continues its task when a long chat leaves no room for a reply. Before, some
  endpoints refused the message with a "max_output_tokens" error, and each later message failed until you selected
  "New chat". On a server, the server must also be on the new version.
