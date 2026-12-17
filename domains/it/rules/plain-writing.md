---
name: plain-writing
rule: A text for people holds nothing a chat program left behind, no placeholder never filled in, and no pile of the signs of machine writing.
level: checked
check:
  kind: text
  files: ["*.md", "*.mdx", "*.txt", "*.rst", "*.adoc", "*.html", "*.htm"]
  except-files:
    - workspaces/*/memory/*
    - workspaces/*/profile.md
    - workspaces/*/conventions.md
    - workspaces/*/inbox/*
    - workspaces/*/projects/*/plans/*
    - workspaces/*/projects/*/specs/*
    - workspaces/*/projects/*/state/*
    - workspaces/*/projects/*/decisions/*
    - workspaces/*/projects/*/research/*
    - workspaces/*/projects/*/project.md
    - workspaces/*/projects/*/summary.md
    - workspaces/*/projects/*/todos.md
    - workspaces/*/projects/*/roadmap.md
  patterns: [chat-markup, unfilled-placeholder]
  weak:
    together: 3
    words:
      [delve, delves, delved, delving, crucial, pivotal, underscores, underscored, showcase, showcases, showcased, multifaceted, leverage, leverages, leveraged, leveraging, foster, fosters, fostered, groundbreaking, tapestry, testament, vibrant, nestled, boasts, intricate, intricately, meticulous, meticulously, commendable, seamless, seamlessly, invaluable, noteworthy, remarkable, remarkably, palpable, camaraderie, amidst, realm, realms, nuanced, transformative, interplay, unparalleled, unveil, unveils, unveiled, unveiling, bolster, bolsters, bolstered, bolstering, garner, garners, garnered, garnering, streamline, streamlines, streamlined, streamlining, elevate, elevates, elevated, elevating, empower, empowers, empowered, empowering, comprehensive]
    phrases: [serves as, stands as, experts argue, observers have noted, studies show, important to note, worth noting, in the heart of, I hope this helps, "Certainly!", as an AI language model, as of my last knowledge update]
    signs: ["—", "“"]
    patterns: [not-just-but, not-this-it-is-that, clause-on-the-end, closing-words, bold-list, emoji-opening]
    times: { "—": 3, "“": 3 }
acts: refuse
instead: Take out what the chat program left, and put the real value where the placeholder stands. A text that is about such a sign puts it in inline code.
lets-through: [code and quoted lines, a template with fields of its own, one weak sign or two, what stood in the file before, "the plans, notes, records and memory of a workspace"]
sources:
  refused: ["Signs of AI writing, English Wikipedia, https://en.wikipedia.org/wiki/Wikipedia:Signs_of_AI_writing"]
  weak:
    - Signs of AI writing, English Wikipedia, https://en.wikipedia.org/wiki/Wikipedia:Signs_of_AI_writing
    - Kobak and others, Delving into LLM-assisted writing in biomedical publications through excess vocabulary, https://arxiv.org/abs/2406.07016
    - Liang and others, Monitoring AI-Modified Content at Scale, https://arxiv.org/abs/2403.07183
    - Reinhart and others, Do LLMs write like humans?, https://arxiv.org/abs/2410.16107
    - Em-ergence of the em-dash, https://arxiv.org/abs/2606.29540
  judgement:
    - Signs of AI writing, English Wikipedia, https://en.wikipedia.org/wiki/Wikipedia:Signs_of_AI_writing
    - Reinhart and others, Do LLMs write like humans?, https://arxiv.org/abs/2410.16107
given-by: product
given-on: 2026-12-17
---

Text that reads as if a machine wrote it loses its reader, and what makes it read so has been studied and published. This rule is made from those findings and from nothing else.

Two signs are refused, since nobody writes them on purpose: the markup a chat program leaves for its sources, which Wikipedia's page calls "an unambiguous indicator", and a place in capitals that was never filled in.

No source calls a word, a turn of phrase or a dash proof for one text. Each of them is ordinary by itself, and what the studies found is that they come together, and more often than people use them. So they count from three in one section on, they are shown and not refused, and the long dash and the curly quotation mark count only from three times on. The sources warn against mending the sign and leaving the text as empty as it was: read the section again and say what it has to say.

What code cannot see, such as three things named for the rhythm or importance blown up, is in the guide on writing, `domains/it/writing.md`, with each sign and its source.

Not looked at: the conversation, source files, and the plans, notes, records and memory that Duncan keeps in its workspaces.

## History

- 2026-12-17: shipped with the product, on for every install.
