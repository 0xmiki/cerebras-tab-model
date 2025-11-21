# Tab Model with general‑purpose LLM

This was an experiment to see if a general‑purpose LLM can feel as good as a custom code completion model.

It runs on Cerebras (gpt-oss-120b) and, in practice, feels about as fast as Copilot (sometimes faster) with reasoning enabled!

It is very flexible.

One example is that it doesn’t try to auto‑complete comments. It treats them as a prompt or a list of steps to follow. A general purpose LLM is convenient for features like this.

   <img src="https://raw.githubusercontent.com/0xmiki/cerebras-tab-model/refs/heads/main/demo.gif" width="100%"/>

## Trying it out

You’ll need a Cerebras API key.

Add it to your editor `settings.json`:

```jsonc
{
  "tabExtension.cerebrasApiKey": "YOUR_API_KEY"
}
```
