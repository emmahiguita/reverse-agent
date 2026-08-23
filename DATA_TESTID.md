# Stable locator contract: data-testid first

Reverse Agent Bridge v0.2 treats testing attributes as the strongest browser automation contract.

## Priority

The resolver ranks locators automatically:

1. `testId`
2. `role`
3. `label`
4. `placeholder`
5. `text`
6. `css`

This means a provider manifest can contain several fallbacks without depending on its order.

## Default data-testid

```json
{ "kind": "testId", "value": "chat-composer" }
```

Equivalent DOM contract:

```html
<textarea data-testid="chat-composer"></textarea>
```

## Custom testing attributes

Only safe `data-*` attributes are accepted:

```json
{ "kind": "testId", "value": "prompt", "attribute": "data-qa" }
```

The attribute name must match `data-[a-z0-9_-]+`. Arbitrary attributes such as `onclick` are rejected.

## Discovering selectors on a real chat

After authenticating with the persistent browser profile:

```powershell
npm run dev -- doctor-provider --provider config/providers/my-chat.json
```

The report shows which configured locator matched and enumerates stable testing attributes exposed by the current DOM (up to 200 entries), including common families such as `data-testid`, `data-qa`, `data-pw`, and `data-cy`.

## Third-party limitation

Reverse Agent Bridge cannot add a durable `data-testid` contract to a third-party SaaS UI that does not expose one. In that case it falls back to accessibility-first locators (`role`, `label`) and only then to text/CSS. Provider manifests isolate selector drift from the agent core.
