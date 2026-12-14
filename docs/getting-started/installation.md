# Installation

You need OpenCode `>=2.4.5 <2.6.0`, the plugin's supported range, and it is tested on 2.5.1. Nothing else: the plugin
has no runtime dependency, and the built entry is committed, so the install needs no build step.

## Add the plugin

```sh
opencode plugin add github:we-the-rebel-alliance/inference-plugin#v0.0.10
```

The tag is the release you install. `v0.0.10` is the latest release. `master` builds nothing and is not an install
target.

## Sign in

Open OpenCode and run `/connect`, then choose **Inference** and paste a key from
<https://openrouter.ai/settings/keys>. One account needs no options at all.

The plugin holds one OpenRouter API key per account alias, as an OpenCode integration. It requests no OAuth scope. The
key is read only at the transport boundary, when `extract` or `decide` runs on an enabled route, and it is sent only to
`https://openrouter.ai`. It is never a plugin option, never logged, never returned and never stored.

## Several accounts

One alias per OpenRouter account or person, each signed in on its own:

```jsonc
// opencode.json
{
  "plugins": [
    {
      "package": "github:we-the-rebel-alliance/inference-plugin#v0.0.10",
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
