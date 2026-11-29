import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';

const scoreboard=readFileSync(new URL('../web/src/components/Tracker/ZshopScoreboard.tsx',import.meta.url),'utf8');
const styles=readFileSync(new URL('../web/src/styles/zshop.css',import.meta.url),'utf8');

assert.match(scoreboard,/title=\{lang==='en'\?'Yellow cards':'Kartonë të verdhë'\}>🟨/,
 'yellow-card column keeps its own label and icon');
assert.match(scoreboard,/title=\{lang==='en'\?'Red cards':'Kartonë të kuq'\}><span className="zshop-red-card-icon"[^>]*\/>/,
 'red cards have a distinct red-card icon');
assert.match(scoreboard,/yellowCards:match\.yellowCards\?\.home/);
assert.match(scoreboard,/yellowCards:match\.yellowCards\?\.away/);
assert.match(scoreboard,/redCards:match\.redCards\?\.home/);
assert.match(scoreboard,/redCards:match\.redCards\?\.away/);
assert.match(scoreboard,/row\.yellowCards\?\?'—'/,
 'zero yellow cards remain visible as 0 instead of falling back to a dash');
assert.match(scoreboard,/row\.redCards\?\?'—'/,
 'zero red cards remain visible as 0 instead of falling back to a dash');
assert.match(styles,/\.zshop-red-card-icon\{[^}]*background:#e53935/);
assert.match(styles,/\.zshop-score-table>div\{[^}]*repeat\(4,34px\)/,
 'desktop scoreboard reserves a fourth counter column');
assert.match(styles,/\.zshop-score-table>div\{grid-template-columns:minmax\(0,1fr\) repeat\(4,30px\)\}/,
 'mobile scoreboard reserves a fourth counter column');

console.log('PASS scoreboard: yellow and red cards displayed separately with responsive four-stat layout');
