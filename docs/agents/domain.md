# Domain Docs

This file tells the engineering skills how to use the domain documents of this repository when they examine the code.

## Read these files first

- **`GLOSSARY.md`** at the root of the repository.
- **`docs/adr/`**: read the ADRs about the area where you work.

If one of these files is not there, **continue, and do not tell the user**. Do not recommend that you make the file before it is necessary. The `/domain-modeling` skill (`/grill-with-docs` and `/improve-codebase-architecture` start it) makes these files only when the project makes a decision, for example about a term.

## File structure

This repository has one context:

```
/
├── GLOSSARY.md
├── docs/adr/
│   ├── 0001-core-carries-out-its-effects-through-a-host.md
│   ├── 0002-the-papers-rhythm-without-timing-settings.md
│   ├── 0003-the-persons-input-alone-as-presence.md
│   ├── 0004-any-input-read-at-each-tick.md
│   └── 0005-input-counts-at-two-ticks-in-a-row.md
├── lib/core/
└── packages/
    ├── claude/
    └── pi/
```

## Use the words of the glossary

When your output gives the name of a domain concept (in an issue title, a refactor proposal, a hypothesis, or a test name), use the term that `GLOSSARY.md` gives. Do not use a synonym that the glossary tells you not to use.

If the glossary does not have the concept that is necessary for you, there are two possible causes. Possibly you use words that the project does not use (think again). Or the glossary has a gap (record it for `/domain-modeling`).

## Tell about differences from an ADR

If your output does not agree with an ADR, do not ignore the ADR. Tell the user clearly, as in this example:

> _Contradicts ADR-0001 (core carries out its effects through a host), but worth reopening because…_
