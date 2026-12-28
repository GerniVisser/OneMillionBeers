# Photo benchmark

Runs the same beer photos through several vision models and shows their answers side by side, so you can settle the model, the prompt and the JSON schema before building the real pipeline. It is a local tool and is not deployed.

## Use it

From the repository root:

```bash
pnpm install
```

```bash
cp packages/photo-bench/.env.example packages/photo-bench/.env.local
```

Put your keys in `.env.local`, then start it and open http://localhost:4400:

```bash
pnpm bench
```

Edit the prompt, schema or rules on the page, start with 20 photos, and press **Run**. Every run keeps a copy of the settings it used, so you can go back and compare. A run stops at `max_usd_per_run` in `config.json`.

## Files

| File                | What it holds                                                          |
| ------------------- | ---------------------------------------------------------------------- |
| `bench/prompt.txt`  | The prompt sent with every photo                                       |
| `bench/schema.json` | The JSON format every answer must follow                               |
| `bench/config.json` | Models, prices, spending limit, and the rules that decide show or hold |
| `bench/photos.json` | The 500 photos and their expected answers                              |
| `data/`             | Downloaded photos, runs and your review marks. Ignored by git          |

Changing `rules` needs no new run: the page re-scores the saved answers. If you rename a field that `rules` uses, rename it there too.

## The photos

Almost every photo on the site is a real beer, so most of the "not a beer photo" examples are made from real ones: a crop with no beer in it, a meme caption, or a mock chat screenshot. `make` in `photos.json` holds the recipe. To test real memes or other images, drop them into `data/extra/not_beer/` or `data/extra/beer/`. They go to the front of the list.

The expected answers were labelled by Claude by eye. Correct any you disagree with on the page.

## From the terminal

```bash
pnpm bench run --limit 20
```

```bash
pnpm bench run --retry 20261228-101500
```

`export` writes the latest run as one HTML file that opens without the server:

```bash
pnpm bench export --out photo-bench.html
```
