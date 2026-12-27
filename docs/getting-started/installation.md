# Installation

The plugin is made for OpenCode `2.6.7`; another version still starts, and `status` reports it as untested. The manifest's
`tested` list is empty until stock binary qualification is recorded. Nothing else: the plugin has no runtime
dependency, and the built entry is committed, so the install needs no build step.

## Add the plugin

```sh
opencode plugin add github:we-the-rebel-alliance/inference-plugin#v0.0.0-beta.2
```

`v0.0.0-beta.2` is a beta release for OpenCode 2.6.7. `master` builds nothing and is not an install target.

## Sign in

Open OpenCode and run `/connect`, then choose **Inference** and sign in or paste a Models gateway credential. OpenCode
owns the sign-in screen and the connection state. One account needs no options at all; set `gatewayUrl` to
the HTTPS origin of your Models gateway (or a loopback address for local self-hosting and tests).

The plugin resolves one Models bearer credential per account alias through neutral `resourceToken("models")`, from a
host bridge, a resource-token broker or an OpenCode integration sign-in. It requests no OAuth scope because the
integration stores a key per alias, so requested and verified scopes are both empty. The credential is read only at
the transport boundary, when `commit_extract` or `commit_decide` runs on an enabled route, and it is sent only to the
configured Models gateway origin. It is never a plugin option, never logged, never returned and never stored.

## Several accounts

One alias per Models account or person, each signed in on its own:

```jsonc
// opencode.json
{
  "plugins": [
    {
      "package": "github:we-the-rebel-alliance/inference-plugin#v0.0.0-beta.2",
      "options": {
        "accounts": {
          "work": {},
          "personal": {}
        }
      }
    }
  ]
}
```

`work` signs in to the integration **Inference (work)**, whose id is `inference-work`; `personal` signs in to
**Inference (personal)**. The default account, with no `accounts` option, is signed in to **Inference**. Changing or
adding an alias changes its integration id and starts a new connection; an old alias never approves the new one. See
[Accounts](../accounts.md) for the names and the profile.

## Check the sign-in

Ask OpenCode for the plugin's status, or call it in Code Mode:

```js
await tools.inference.status()
```

Every alias is `ready`, `needs_sign_in` or `error`, with one next step. `probe` answers one alias:

```js
await tools.inference.probe({ account: "work" })
```

`status` and `probe` read the connection's presence and status, never the key, and send nothing.

## Next

- [Quickstart](quickstart.md): the first call.
- [Configuration](../configuration.md): every option and an example.
