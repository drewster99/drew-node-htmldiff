// Recomputes the expected matches in matching_baseline.json with the current library, keeping
// every case's name and inputs. Run only after reviewing each case whose matches change (see
// row 4.3 in docs/plans/2026-12-11-review-fixes.md): the fixture pins reviewed results.
//
//     node test/fixtures/regenerate_matching_baseline.js
var fs = require('fs');
var path = require('path');
var diff = require('../../js/htmldiff');

var fixturePath = path.join(__dirname, 'matching_baseline.json');
var cases = JSON.parse(fs.readFileSync(fixturePath, 'utf8'));
var changed = [];

cases.forEach(function(testCase, index){
    var beforeTokens = diff.htmlToTokens(testCase.before, testCase.atomicTags);
    var afterTokens = diff.htmlToTokens(testCase.after, testCase.atomicTags);
    var segment = diff._internal.findMatchingBlocks.createSegment(beforeTokens, afterTokens, 0, 0);
    var matches = diff._internal.findMatchingBlocks(segment).map(function(match){
        return [match.startInBefore, match.startInAfter, match.length];
    });
    if (JSON.stringify(matches) !== JSON.stringify(testCase.matches)){
        changed.push(index + ' (' + testCase.name + ')');
    }
    testCase.matches = matches;
});

fs.writeFileSync(fixturePath, JSON.stringify(cases) + '\n');
console.log(changed.length + ' case(s) changed' +
    (changed.length ? ': ' + changed.join(', ') : ''));
