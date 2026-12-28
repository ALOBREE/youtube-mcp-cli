import {test} from 'node:test';
import assert from 'node:assert/strict';
import {readTool} from '../src/reads.mjs';

const channel = {id:'owner', uploads:'UU-test'};
const videoId = 'first-video';
const another = 'other-video';
function clip(id, channelId = channel.id, duration = 'PT1M40S') {
  return {id, snippet:{channelId,title:'title ' + id, tags:['tag']}, status:{privacyStatus:'private'},
    contentDetails:{duration}, statistics:{viewCount:'11'}};
}
function call(name, args, api) {
  return readTool('yt_' + name, args, {channel, api});
}
function report(names, rows) {
  return {columnHeaders:names.map(name => ({name})), rows};
}
const noCall = () => assert.fail('Neočekivan HTTP poziv');
const dates = {startDate:'2026-02-01',endDate:'2026-02-28'};

test('Channel and video detail use the authorized identity', async () => {
  const ch = await call('channel', {}, (path,q) => {
    assert.equal(path, 'channels');
    assert.equal(q.mine, true);
    return {items:[{id:'other'}, {id:'owner', snippet:{title:'Owner'}, statistics:{videoCount:'2'}}]};
  });
  assert.equal(ch.title, 'Owner');
  const detail = await call('video', {videoId}, (path, q) => {
    assert.equal(path, 'videos');
    assert.equal(q.id, videoId);
    return {items:[clip(videoId)]};
  });
  assert.equal(detail.privacyStatus,'private');
  assert.deepEqual(detail.tags,['tag']);
});

test('Uploads follow owner playlist order and keep the page token', async () => {
  const videos = await call('videos', {pageToken:'next'}, (path,q) => {
    if (path === 'playlistItems') {
      assert.deepEqual([q.playlistId,q.maxResults,q.pageToken], ['UU-test',30,'next']);
      return {items:[videoId,another].map(v => ({contentDetails:{videoId:v}})), nextPageToken:'more'};
    }
    assert.equal(q.id, [videoId,another].join(','));
    return {items:[clip(another),clip(videoId)]};
  });
  assert.deepEqual(videos.items.map(v => v.videoId),[videoId,another]);
  assert.equal(videos.nextPageToken, 'more');
});

test('Foreign videos are rejected before requesting any activity', async () => {
  const api = (path) => {
    assert.equal(path, 'videos');
    return {items:[clip(videoId,'foreign')]};
  };
  for (const action of ['video','comments','analytics','retention'])
    await assert.rejects(call(action,{videoId},api), /povezanom kanalu/);
  await assert.rejects(call('compare_retention',{videoIds:[videoId]},api),/povezanom kanalu/);
  await assert.rejects(call('channel',{},()=>({items:[]})),/vezu/);
});

test('Playlists and ordered playlist items are restricted by owner', async () => {
  const own = {id:'PL-ok',snippet:{title:'My list',channelId:'owner'},contentDetails:{itemCount:1}};
  const foreign = {id:'PL-bad',snippet:{channelId:'foreign'}};
  const lists = await call('playlists', {}, (path,q) => {
    assert.ok(q.mine);
    return {items:[own,foreign]};
  });
  assert.deepEqual(lists.items.map(x=>x.playlistId), ['PL-ok']);
  const items = await call('playlist_videos', {playlistId:own.id}, (path,q) => {
    if (path === 'playlists') return {items:[own]};
    assert.equal(q.playlistId, own.id);
    return {items:[{snippet:{title:'A',position:0,videoOwnerChannelId:'owner'},contentDetails:{videoId}}]};
  });
  assert.equal(items.items[0].videoId, videoId);
  assert.equal(items.items[0].position,0);
  await assert.rejects(call('playlist_videos',{playlistId:foreign.id}, path => {
    assert.equal(path,'playlists');
    return {items:[foreign]};
  }), /povezanom kanalu/);
});

test('Comments use the UTC cutoff, distinguish comment IDs and follow pages', async () => {
  const comments = await call('comments',{since:'2026-03-20',limit:10},(path,q) => {
    assert.equal(path,'commentThreads');
    assert.equal(q.textFormat,'plainText');
    assert.equal(q.allThreadsRelatedToChannelId,'owner');
    return {nextPageToken:'after',items:['2026-03-20T00:00:00Z','2026-03-19T23:59:59Z'].map((publishedAt,i) =>
      ({id:'thread' + i,snippet:{videoId,channelId:'owner',topLevelComment:{
        id:'parent' + i,snippet:{textDisplay:'Text',publishedAt}}}}))};
  });
  assert.deepEqual(comments.items.map(x => x.commentId),['parent0']);
  assert.equal(comments.nextPageToken, 'after');
  const replies = await call('replies',{commentId:'parent0'},(path,q) => {
    assert.equal(path,'comments');
    if (q.id === 'parent0') return {items:[{id:q.id,snippet:{channelId:'owner'}}]};
    assert.equal(q.parentId, 'parent0');
    return {items:[{id:'reply',snippet:{parentId:q.parentId,textDisplay:'Reply'}}]};
  });
  assert.equal(replies.items[0].text,'Reply');
  await assert.rejects(call('replies',{commentId:'other'},(p,q) => {
    assert.equal(q.id,'other');
    return {items:[{id:q.id,snippet:{channelId:'foreign'}}]};
  }), /glavnog komentara/);
});

test('Analytics isolates traffic metrics and supports ranked, daily and country views', async () => {
  for (const [by,dimension] of Object.entries({total:undefined,day:'day',traffic:'insightTrafficSourceType',video:'video',country:'country'})) {
    const data = await call('analytics', {by,endDate:dates.endDate}, (path, q) => {
      if (path === 'videos') return {items:[clip(videoId)]};
      assert.equal(path,'reports');
      assert.equal(q.ids,'channel==MINE');
      assert.equal(q.dimensions,dimension);
      assert.equal(q.startDate,dates.startDate);
      if (by === 'traffic') assert.equal(q.metrics,'views,estimatedMinutesWatched');
      if (by === 'video') {
        assert.equal(q.sort,'-views');
        assert.ok(q.maxResults <= 50);
        return report(['video','views'],[[videoId,22]]);
      }
      return report(['views'],[[22]]);
    });
    assert.equal(data.rows[0].views,22);
    if (by === 'video') assert.equal(data.rows[0].title,'title ' + videoId);
  }
  const data = await call('analytics',{videoId},(path,q)=>{
    if(path === 'videos') return {items:[clip(videoId)]};
    assert.equal(q.filters,'video==' + videoId);
    assert.equal(Date.parse(q.endDate) - Date.parse(q.startDate), 27 * 86400000);
    return {};
  });
  assert.deepEqual(data.rows,[]);
});

test('Retention reports use one filter per video, preserve replays and show drops in percentage points', async () => {
  const query = (path, q) => {
    if (path === 'videos') return {items:[clip(videoId),clip(another,'owner','PT20S')]};
    assert.equal(path,'reports');
    assert.equal(q.dimensions,'elapsedVideoTimeRatio');
    assert.ok(['video==' + videoId,'video==' + another].includes(q.filters));
    return report(['elapsedVideoTimeRatio','audienceWatchRatio'],[[.3,.85],[.29,1.2],[.31,.82],[.32,.81],[.33,.65]]);
  };
  const v = await call('retention',{videoId,...dates},query);
  assert.equal(v.curve[0].watchPercent,120);
  assert.equal(v.near30.second,30);
  assert.deepEqual(v.largestDrops.map(d=>d.percentagePoints),[35,16,3]);
  const comparison = await call('compare_retention',{videoIds:[videoId,another]},query);
  assert.equal(comparison.items[1].near30,null);
  assert.equal(comparison.items[0].curve,undefined);
  const empty = await call('retention',{videoId},(p)=> p === 'videos' ? {items:[clip(videoId)]} : {});
  assert.equal(empty.near30,null);
  assert.deepEqual(empty.largestDrops,[]);
});

test('Malformed arguments and conflicting filters never issue requests', async () => {
  for (const [name,args] of [['videos',{limit:51}],['video',{videoId:videoId + ',' + another}],
    ['comments',{since:'2026-02-29'}],['analytics',{startDate:'2026-05-01',endDate:'2026-04-30'}],
    ['analytics',{by:'video',videoId}],['analytics',{by:'other'}],['compare_retention',{videoIds:[]}],
    ['compare_retention',{videoIds:[videoId,videoId]}],['compare_retention',{videoIds:Array(31).fill(videoId)}],
    ['unknown',{}]]) await assert.rejects(call(name,args,noCall), err => err.code !== 'ERR_ASSERTION');
});
