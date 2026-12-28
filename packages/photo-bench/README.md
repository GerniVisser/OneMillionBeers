# Photo benchmark

Runs the same beer photos through several vision models and shows their answers side by side, so you can settle the model, the prompt and the JSON schema before building the real pipeline. It is a local tool and is not deployed.

The plan for production, with a newer prompt tested on these photos, is in [`doc/PHOTO_CHECK_HANDOVER.md`](../../doc/PHOTO_CHECK_HANDOVER.md).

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
| `bench/photos.json` | The 642 photos and their expected answers                              |
| `bench/labels.json` | Labels you corrected and photos you checked. Commit it to share them   |
| `data/`             | Downloaded photos, runs and "best answer" picks. Ignored by git        |

Changing `rules` needs no new run: the page re-scores the saved answers. If you rename a field that `rules` uses, rename it there too.

## The photos

Almost every photo on the site is a real beer, so most of the "not a beer photo" examples are made from real ones: a crop with no beer in it, or a mock chat screenshot. A caption or sticker on a real beer photo still counts as a beer, and so does an empty glass or a drink that might be a beer. `make` in `photos.json` holds the recipe. To test real memes or other images, drop them into `data/extra/not_beer/` or `data/extra/beer/`. They go to the front of the list.

Three groups show what people liked and disliked, using the WhatsApp reactions from 12 November to 28 December 2026:

- `most_reactions`: photos with 5 or more reactions.
- `no_reactions`: for each of those, the photo nobody reacted to that was posted closest in time in the same WhatsApp group.
- `crossed_out`: photos that got a ❌ or 👎, mostly from two or more people.

The results show how often each model scores a popular photo above an ordinary one. It adds up the composition, scenery and fun scores. To use other fields, list them in `rules.interest_from`.

Deleted photos can't be tested. Deleting the WhatsApp message removes the photo from storage for good.

The expected answers were labelled by Claude by eye. Correct them under **Check photos** before trusting a score. Click a photo for the original file, label it with the keys 1, 2 and 3, and move with the arrow keys. **Score only photos I have checked** leaves the rest out of the results.

## What the models see

Each photo is shrunk so its longest side is at most `image_px` (1024) and saved again as a JPEG at quality 85, without its metadata. The models get the whole photo in its own shape, portrait or landscape, with no cropping and no borders. The only exceptions are the test images described above. A higher `image_px` shows more detail and costs more on most models.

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
