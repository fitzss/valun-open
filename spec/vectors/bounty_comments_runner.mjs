// The JavaScript half of check_bounty_comments.py: every case of spec/vectors/bounty-comments.json through
// js/src/gh.js parseBountyComment, one JSON line per answer.
import { readFileSync } from 'node:fs'
import { parseBountyComment } from '../../js/src/gh.js'

const vectors = JSON.parse(readFileSync(new URL('./bounty-comments.json', import.meta.url), 'utf8'))
for (const c of vectors.cases) console.log(JSON.stringify(parseBountyComment(c.text)))
