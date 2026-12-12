// Timing checks shared by the specs. The test machine is shared and often heavily loaded (load
// averages of 65-80 were seen), so a tight absolute limit fails for reasons that have nothing to
// do with the code. Growth is what separates linear from quadratic work, and load slows both
// sizes of a comparison alike, so these helpers compare the best of three runs at two sizes.
// Kept outside test/*.js so that mocha does not load it as a spec.

/**
 * The shortest of three runs of work, in milliseconds. The shortest run is the one least
 * disturbed by other processes and by garbage collection.
 *
 * @param {function()} work The work to time.
 *
 * @return {number} The best time.
 */
function bestOfThree(work){
    var best = Infinity;
    for (var run = 0; run < 3; run++){
        var started = process.hrtime();
        work();
        var elapsed = process.hrtime(started);
        best = Math.min(best, elapsed[0] * 1000 + elapsed[1] / 1e6);
    }
    return best;
}

/**
 * Expects the time of work to grow by less than bound when its input grows by factor. Linear
 * work grows by about factor, quadratic work by about factor squared; the bound sits between.
 * The small size runs first and once more unmeasured, so that compilation is not counted.
 *
 * @param {function(number): function()} makeWork Prepares the input of the given size and
 *    returns the work to time, so that building the input is not timed.
 * @param {number} size The small size.
 * @param {number} factor How many times larger the large size is.
 * @param {number} bound The largest accepted ratio of the two times.
 *
 * @return {{small: number, large: number, ratio: number}} The times, for the message.
 */
function expectGrowthBelow(makeWork, size, factor, bound){
    var smallWork = makeWork(size);
    smallWork();
    var small = bestOfThree(smallWork);
    var large = bestOfThree(makeWork(size * factor));
    // Below a millisecond, timer resolution and noise dominate the ratio.
    var ratio = large / Math.max(small, 1);
    expect(ratio, 'time ×' + ratio.toFixed(1) + ' (' + small.toFixed(1) + ' ms → ' +
        large.toFixed(1) + ' ms) for input ×' + factor).to.be.below(bound);
    return {small: small, large: large, ratio: ratio};
}

module.exports = {
    bestOfThree: bestOfThree,
    expectGrowthBelow: expectGrowthBelow
};
