# Set up a personal Dot with Codex

[Русский](dots-setup.md)

Setup is optional. If you already have a Dot, sign in to Codex with ChatGPT and open **Dots** in Lavendock. Chat, attachments, and notifications work without computer access.

To have Codex guide you through setup, open this repository and send it the following message.

> Read docs/dots-setup.en.md. Check if I have a personal Dot. If I don't, help me create one. I only need chat.

If you also want your Dot to run tasks on Linux, add this line.

> I also want to connect my Lavendock computer to this Dot. Show me what it will have access to and wait for my confirmation before connecting it.

## Instructions for Codex

Tested on December 28, 2026 on Linux with Docker Compose, Codex CLI 0.180.0, and a personal ChatGPT account. This guide uses the ChatGPT client's internal protocol. Fields and feature availability may change. If a response differs from the guide, stop at the last confirmed step and report the discrepancy.

Ask only for decisions the user has yet to make. Creating a personal Dot requires a name, a short description, and the user's consent. If the user wants a shared Dot, direct them to the ChatGPT interface. Only personal Dot creation has been tested here. Connecting apps, a computer, or additional permissions requires a separate request.

### 1. Check the account and find the Dot

1. Identify the running Lavendock instance, its working directory, its Codex profile, and how the service starts. Check for the [Dots service](../dots-service.ts). Use the existing app-server to avoid starting a second instance with the same profile.
2. Send an authenticated `POST /api/dots` request to **the local Lavendock instance** with JSON `{"action":"list"}`. Use the existing Lavendock session or its configured server authentication. The response includes `owner` and a `dots` array with `id`, `name`, `primary`, and `shared` fields. Keep the `owner` value for this account. It is an identifier.
3. Reuse an existing Dot. If several could match, ask the user which one to use. The `/dot` command opens the primary Dot, and `/dots` opens the list. If the chat opens and the user only asked for chat, **stop here**.

If this session cannot make the local request, ask the user to check the list with the **Dots** button. Keep passwords, cookies, and tokens out of the conversation.

### 2. Create a personal Dot if needed

The paths below without the `/api/dots` prefix are **ChatGPT** endpoints. Use `https://chatgpt.com/backend-api/` as the base URL and make requests from the server.

- Use the existing ChatGPT login for the same user and account. See `dotAuth` in [server.ts](../server.ts) and `dotIdentity` in [dots-service.ts](../dots-service.ts). In the tested file-based setup, a one-off local process read `tokens.access_token` and `tokens.account_id` from `$CODEX_HOME/auth.json` into memory.
- Send these values only to that host in the `Authorization: Bearer <access_token>` and `ChatGPT-Account-Id: <account_id>` headers. Disable redirects and use Lavendock's configured network route. Set `Content-Type: application/json` for JSON requests.
- Keep secrets, headers, and full responses out of terminal output, command text, project files, and logs. Use the existing profile and leave token refresh to Codex. On HTTP 401, check the Codex login. On HTTP 403, check account permissions and connectivity. Treat request failures as errors.

Before creating a Dot, check `GET tbo?limit=25&include_room_preview=true` and follow any `cursor` values. Check the `profile` field from `GET tbo/primary`, and include unnamed entries in your search. Only create a Dot if no matching entry exists and creation is not already in progress.

After the user confirms, send **one** `POST tbo` request. Use a JSON serializer to insert the agreed name and description. The tested request for a personal Dot omits `scope`.

```json
{
  "display_name": "Orion",
  "description": "A personal assistant for research and tracking tasks.",
  "avatar_type": "default",
  "avatar_manifest": {"schema_version": 1, "tint": "gray"},
  "create_thread": true,
  "should_initialize": true
}
```

The tested request returned HTTP 201. Fetch the list and primary profile again. Check the new entry's ID, description, and `scope: personal`. If its name is blank, use `PATCH tbo/{id}` with JSON `{"display_name":"Orion"}`, substituting the chosen name. The tested PATCH returned HTTP 200. Only update the newly created entry.

Use `GET tbo/{id}` to confirm that the Dot is `active` and has the expected name, a `messaging_room_id`, and an `active_root_thread_id`. If initialization is slow or a request times out, retry only the read requests. Open the chat from the Lavendock list and check that its history loads. Send a test message only if the user requests one.

**Chat setup is complete.** The remaining steps are for running tasks on a computer.

### 3. Prepare the Linux host to run tasks

Show the user the selected Dot and computer, the account that runs the service, and the directories that account can access. In Docker, access covers the container environment, including mounted projects and potentially the Codex profile. Pairing may allow the agent to run commands on its own and read or modify files with those permissions. An empty `selected_capability_roots` list does not guarantee isolation. Ask the user to confirm persistent access and warn them about any restart interruption.

Check the [Lavendock executor](../dot-executor.ts), verify that `codex exec-server --help` works, and inspect the service configuration. Reuse the UUID of an existing device. Generate a UUID once for a new installation, for example with `bun -e 'console.log(crypto.randomUUID())'`. Use the `owner` value from step 1 for the same account.

Add the following to the existing service environment in [compose.release.yaml](../compose.release.yaml), replacing the placeholders. For other installations, use their service name and normal configuration method.

```yaml
services:
  lezi:
    environment:
      LAVENDOCK_EXECUTOR_INSTALLATION: "<persistent installation UUID>"
      LAVENDOCK_EXECUTOR_OWNER: "<owner from the Lavendock response>"
      LAVENDOCK_EXECUTOR_NAME: "Lavendock Linux"
```

Preserve current settings, volumes, and a copy of the previous configuration for rollback. Keep local values out of Git. If you use a separate Compose file, include it in subsequent launches. Validate the active set of Compose files with `docker compose config -q`. Changing environment variables requires recreating the service. When Codex is running inside that service, perform the switch and checks from the host or continue after the session is restored.

Lavendock registers the device through `POST flora/cca/executor` and starts `codex exec-server`. Let Lavendock handle registration and leave Remote Control disabled. Wait for `[executor] connected` to confirm network connectivity, then verify pairing separately.

### 4. Pair the selected device

1. Read the selected personal Dot's profile again and record its `id` and current `active_root_thread_id`. Encode substituted values as URL components.
2. Send `GET tbo/{id}/computers?expected_thread_id={active_root_thread_id}`. Check for a matching `thread_id`, no `add_device_blocked_reason`, and `local_computer_access_disabled_by_admin: false`.
3. Find the single entry in `computers` with `kind: user` and an `installation_id` that exactly matches the UUID from step 3. Use its `environment_id`. An exact installation UUID is required even if the device name matches. Skip the POST if the device is already paired.
4. Before pairing, confirm `status: connected`, `can_connect: true`, `is_attached: false`, and the user's consent. Send `POST tbo/{id}/computers/{environment_id}/connect?expected_thread_id={active_root_thread_id}` with no body. The tested response was HTTP 204. Use `connect` for this operation. If a conflict occurs or the thread changes, check the current state and target again.
5. Repeat the GET from step 2. Successful pairing requires all three values: `status: connected`, `is_attached: true`, and `can_use_for_tasks: true`. If any are missing, report the actual state.

To verify read access, suggest that the user create a temporary file containing a unique, harmless phrase in an accessible project directory. Ask the Dot to read it by absolute path inside the container. Include only the path in the message. A matching phrase confirms that the Dot can read that file. Delegation to Codex chats requires a separate check.

### Disconnect or pause

- **Revoke the Dot's access.** At the user's request, repeat the device check from step 4. For a paired device with `can_disconnect: true`, the client uses `POST tbo/{id}/computers/{environment_id}/disconnect?expected_thread_id={active_root_thread_id}` with no body. Verify `is_attached: false` with a GET. This endpoint was found in the client and has yet to be tested on a live pairing.
- **Stop the executor on the computer.** Remove the three environment variables and recreate the service with the same volumes. This affects every Dot using the executor. The cloud pairing persists until revoked.
- **Pause the Dot.** Use the pause and resume controls in the personal Dot menu. The computer stays paired during a pause.
