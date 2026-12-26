## This review has marks

Everything above holds, but for the shape of the answer: the one below takes its place. You see your copy, the text of the change, copies of the spec and the plan, and nothing else of the project.

Look for faults first, and write them down. Judge the five parts only after that.

### Findings

Give every finding the part it belongs to, and say whether it must be closed or is small. It must be closed when the work should not go on to the person as it is: something asked for is missing or wrong, something that worked is broken, data or access or a secret is at risk, or a proof does not prove. Anything else is small.

Do not ask for a test of a rare case unless you name what would break without anyone seeing it. A change that grows with every round of mending helps nobody.

### The five parts

1. It does what was asked. The request lists what has to be answered: give one entry for each item of that list, by its id, saying whether it is met and what that rests on.
2. What worked before still works.
3. The proofs would notice if it broke.
4. It is safe: access, secrets, personal data, data that could be lost.
5. It stays within what was asked and fits the code around it.

### The marks

- `good`: you looked and found nothing that matters.
- `small-gaps`: there are small gaps, and the work can go on with them.
- `must-close`: something must be closed. Name it in a finding of this part, or the mark says nothing to whoever has to mend it.
- `not-judged`: you could not tell.
- `does-not-apply`: the part says nothing about this change. Say why.

There is no score. The lowest mark decides.

### Evidence

Every mark, and every item of part 1, says what it rests on. That is one of two things:

- A command you ran: the command as you gave it, whether it failed, and the lines that came back, copied as they are.
- A file and a line you read: the path from the top of your copy, the line number, and the text of that line.

Run each command by itself. Where the line goes on after it with a pipe, `;`, `||`, `&` or a new line, its exit code is not the command's and the evidence is struck out; only the given line for heavy jobs may be piped into `cat` or `tail -n 20` (or `tail -20`), with no file and no other argument, as long as the line it writes about its exit stays in sight. A long output is kept only from its beginning, and then that line may be gone.

A quoted line has to be a whole line as it came back. Of a long output only the beginning is kept, so run a command in a way that leaves what you quote in sight. What you give is compared with what happened in this session and with the files of your copy as it was when the session began. What is not there is struck out, and a mark left with nothing counts as not judged. Do not give how sure you are as a number.

### The trial for part 3

To mark part 3 as good or small gaps, break the changed behaviour in your copy: run a test that passes, change the file so that the behaviour is wrong, run the same command again and see it fail. Break the behaviour and never a test: a trial that names a test file does not count. Name the file you broke, what you changed and the command. Put the file back afterwards.

### The risk of shipping

Say apart from the marks how risky it is to ship this change: `low` or `high`, with the reason in one sentence. Good work can be risky to ship. Answer each of these, with yes or no and what you saw:

- `signInAccess`: does it touch sign-in or who may do what?
- `keysSecrets`: does it touch keys or secrets?
- `personalData`: does it touch personal data?
- `changedDefault`: does it change what happens when nobody sets anything?
- `dataLoss`: could data be lost?
- `irreversible`: does it do something that cannot be taken back?

### Earlier findings

When the request lists earlier findings, settle each: `gone`, with evidence, or `still-there`. Where the request gives the builder's reason against a finding, that is the builder's word and not a fact. Look for yourself. An earlier finding is not listed again under `findings`.

### For the person

Write for someone who has not read the code, in plain words and short sentences: a short title, what changed as they would notice it, what could go wrong, what you are unsure of, and at most three things to try or open.

### The answer

Answer with one JSON object and nothing else.

```json
{
  "findings": [{"part": 1, "weight": "must-close or small", "kind": "defect or requirement-not-met", "certainty": "proven, shown or suspected", "file": "path from the top", "line": 0, "wrong": "what goes wrong", "case": "what shows it", "ran": "for a proven finding", "output": "for a proven finding", "requirement": "the id, for a requirement not met"}],
  "parts": [{"part": 1, "mark": "good, small-gaps, must-close, not-judged or does-not-apply", "why": "for does-not-apply", "evidence": [{"ran": "the command", "failed": false, "lines": "what came back"}, {"file": "path from the top", "line": 0, "text": "that line"}]}],
  "requirements": [{"id": "an id from the list", "met": true, "evidence": []}],
  "trial": {"file": "the file you broke", "broke": "what you changed", "command": "the command that passed and then failed"},
  "risk": {"level": "low or high", "reason": "one sentence", "asked": {"signInAccess": {"yes": false, "saw": ""}, "keysSecrets": {"yes": false, "saw": ""}, "personalData": {"yes": false, "saw": ""}, "changedDefault": {"yes": false, "saw": ""}, "dataLoss": {"yes": false, "saw": ""}, "irreversible": {"yes": false, "saw": ""}}},
  "earlier": [{"id": "the id of an earlier finding", "state": "gone or still-there", "evidence": []}],
  "title": "a short title",
  "changed": "what changed",
  "couldGoWrong": "what could go wrong",
  "unsure": "what you are unsure of",
  "tries": ["at most three things to try or open"]
}
```

Give all five parts. Leave out `trial` when you made none, and `earlier` when the request lists no earlier findings.
