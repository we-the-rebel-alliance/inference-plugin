# Installation

You need OpenCode `>=2.5.1 <2.7.0`, the plugin's supported range, and it is tested on 2.6.4. Nothing else: the plugin
has no runtime dependency, and the built entry is committed, so the install needs no build step.

## Add the plugin

```sh
opencode plugin add github:we-the-rebel-alliance/inference-plugin#v0.0.14
```

The tag is the release you install. `v0.0.14` is the latest release. `master` builds nothing and is not an install
target.

## Sign in

Open OpenCode and run `/connect`, then choose **Inference** and sign in or paste a Models gateway credential. One
account needs no options at all; set `gatewayUrl` for your Models deployment.

The plugin resolves one Models bearer credential per account alias through neutral `resourceToken("models")`, from a
host bridge, a resource-token broker or an OpenCode integration sign-in. It requests no OAuth scope. The credential is
read only at the transport boundary, when `commit_extract` or `commit_decide` runs on an enabled route, and it is sent only to the
configured Models gateway origin. It is never a plugin option, never logged, never returned and never stored.

## Several accounts

One alias per Models account or person, each signed in on its own:

```jsonc
// opencode.json
{
  "plugins": [
    {
      "package": "github:we-the-rebel-alliance/inference-plugin#v0.0.14",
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
**Inference (personal)**. The default account, with no `accounts` option, is signed in to **Inference**. See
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
