import {test} from 'node:test';
import assert from 'node:assert/strict';
import {CommentaryService,parseSettings} from '../apps/server/dist/commentary/commentary.service.js';
import {synthesizeCommentarySpeech} from '../apps/server/dist/commentary/elevenlabs-commentary.js';

function mockProvider(t, env, fetch){
 for(const [key,value] of Object.entries(env)){
  const previous=process.env[key];
  if(value===undefined)delete process.env[key];else process.env[key]=value;
  t.after(()=>{if(previous===undefined)delete process.env[key];else process.env[key]=previous;});
 }
 return t.mock.method(globalThis,'fetch',fetch);
}
const fact={key:'shoutout:5',kind:'SHOUTOUT',name:'Private Player',hits:3,ticketSize:15,latestHit:true,sequence:5};
const compose=(service,facts,settings,variant)=>service.compose(facts,settings,true,variant);
const answer=text=>Response.json({candidates:[{finishReason:'STOP',content:{parts:[{thought:true,text:'private thought'},{text}]}}]});

test('commentary rejects adult references under family mode',()=>{
 assert.throws(()=>parseSettings({familyFriendly:true,allowSexualReferences:true}),/family friendly/i);
 assert.equal(parseSettings({language:'hi',accent:'indian'}).language,'hi');
 assert.throws(()=>parseSettings({callsEvery:0}),/Invalid commentary/);
 assert.equal(parseSettings({familyFriendly:false,allowSexualReferences:true}).innuendoIntensity,1);
 for(const invalid of [0,5,1.5,'3',null])assert.throws(()=>parseSettings({innuendoIntensity:invalid}),/intensity from 1 to 4/);
});
test('Gemini writes a grounded Hindi reaction without sending player names',async t=>{
 const reaction='लगता है किस्मत ने अब ढोल बजाना शुरू कर दिया है!';
 const fetch=mockProvider(t,{GEMINI_API_KEY:'test-only-key',GEMINI_MODEL:undefined},async(url,options)=>{
  assert.equal(url,'https://generativelanguage.googleapis.com/v1beta/models/gemini-3.5-flash-lite:generateContent');
  assert.equal(options.headers['x-goog-api-key'],'test-only-key');
  const body=JSON.parse(options.body),prompt=body.contents[0].parts[0].text;
  assert.ok(!prompt.includes('Private Player'));
  assert.match(prompt,/"calledOnTicket":3,"ticketSize":15,"latestCallMatched":true/);
  assert.match(prompt,/Hindi.*suitable for children/);
  return answer(reaction);
 });
 const service=new CommentaryService({});
 const line=await compose(service,fact,parseSettings({language:'hi'}));
 assert.equal(fetch.mock.callCount(),1);
 assert.deepEqual(line,{text:`Private Player के टिकट पर 15 में से 3 नंबर आ चुके हैं। ${reaction}`,script:'Private Player के टिकट पर 15 में से 3 नंबर आ चुके हैं।',reaction,gemini:{status:'generated',model:'gemini-3.5-flash-lite'}});
});
test('Gemini audience settings share the fallback and keep provider safety filters on',async t=>{
 let body;
 const responses=[answer('This is a kiss of luck!'),answer('This is a kiss of luck!'),answer('This is a kiss of luck!'),answer('Explicit porn details'),answer('One to go! १')];
 mockProvider(t,{GEMINI_API_KEY:'test-only-key',GEMINI_MODEL:'gemini-3.5-flash-lite'},async(url,options)=>{
  assert.match(url,/gemini-3\.5-flash-lite:generateContent$/);
  body=JSON.parse(options.body);return responses.shift();
 });
 const service=new CommentaryService({}),adult=parseSettings({familyFriendly:false,allowSexualReferences:true});
 const family=await compose(service,fact,parseSettings({innuendoIntensity:3}));
 assert.equal(family.gemini.status,'filtered');assert.equal(family.reaction,null);assert.equal(family.script,family.text);
 assert.equal(body.safetySettings[0].threshold,'BLOCK_LOW_AND_ABOVE');
 assert.doesNotMatch(body.contents[0].parts[0].text,/adults-only audience/);
 const regular=await compose(service,fact,parseSettings({familyFriendly:false,innuendoIntensity:3}));
 assert.equal(regular.gemini.status,'filtered');assert.match(body.contents[0].parts[0].text,/No sexual references/);
 const bold={...adult,innuendoIntensity:3};
 assert.equal((await compose(service,fact,bold)).reaction,'This is a kiss of luck!');
 assert.match(body.contents[0].parts[0].text,/bold, unmistakably suggestive.*never sexualize or tease a person.*non-explicit/);
 assert.equal(body.safetySettings[0].threshold,'BLOCK_MEDIUM_AND_ABOVE');
 assert.equal((await compose(service,fact,bold)).gemini.status,'filtered');
 assert.equal((await compose(service,fact,bold)).gemini.status,'filtered');
});
test('Gemini receives distinct directions for each adults-only intensity',async t=>{
 const prompts=[],filters=[];
 mockProvider(t,{GEMINI_API_KEY:'test-only-key',GEMINI_MODEL:undefined},async(url,options)=>{
  const body=JSON.parse(options.body);
  prompts.push(body.contents[0].parts[0].text);filters.push(body.safetySettings);
  return answer('The ticket is playing hard to get!');
 });
 const service=new CommentaryService({});
 for(const innuendoIntensity of [1,2,3]){
  const settings=parseSettings({familyFriendly:false,allowSexualReferences:true,innuendoIntensity});
  assert.equal((await compose(service,fact,settings)).gemini.status,'generated');
 }
 assert.match(prompts[0],/subtle wink/);
 assert.match(prompts[1],/cheeky double entendre/);
 assert.match(prompts[2],/bold, unmistakably suggestive double entendre/);
 for(const [i,prompt] of prompts.entries()){
  assert.match(prompt,/never sexualize or tease a person.*non-explicit/);
  assert.doesNotMatch(prompt,/Private Player/);
  assert.deepEqual(filters[i],filters[0]);
 }
});
test('After Dark rotates prepared, localized punchlines and requires adults-only opt-in',async t=>{
 const profiles=JSON.stringify([{id:'haryanvi',label:'Hindi · Haryanvi',language:'hi',dialect:'haryanvi',voiceId:'test-voice'}]);
 const fetch=mockProvider(t,{COMMENTARY_VOICE_PROFILES:profiles,GEMINI_API_KEY:'test-only-key'},async()=>answer('A little suspense keeps the game lively!'));
 const service=new CommentaryService({});
 const adult={familyFriendly:false,allowSexualReferences:true,innuendoIntensity:4};
 const number={key:'number:1',kind:'NUMBER',number:42,sequence:1};
 const english=await compose(service,number,parseSettings(adult),0);
 const next=await compose(service,number,parseSettings(adult),1);
 assert.match(english.script,/42/);
 assert.notEqual(english.reaction,next.reaction);
 assert.deepEqual(english.gemini,{status:'after_dark',model:null});
 const hindi=await compose(service,number,parseSettings({...adult,language:'hi'}),0);
 assert.match(hindi.reaction,/ज़रा धीरे/);
 const haryanvi=await compose(service,number,parseSettings({...adult,language:'hi',voiceProfile:'haryanvi',voiceProvider:'elevenlabs'}),0);
 assert.match(haryanvi.reaction,/बोल्या/);
 assert.match(haryanvi.script,/इब निकल्या 42/);
 assert.equal(fetch.mock.callCount(),0);
 const family=await compose(service,number,parseSettings({innuendoIntensity:4}),0);
 assert.equal(family.gemini.status,'generated');
 assert.equal(fetch.mock.callCount(),1);
});
test('Gemini errors are actionable without exposing provider response text',async t=>{
 const cases=[
  [Response.json({error:{message:'test-only-key',details:[{reason:'API_KEY_INVALID'}]}},{status:400}),'invalid_key',400],
  [Response.json({error:{status:'FAILED_PRECONDITION'}},{status:400}),'billing',400],
  [Response.json({error:{code:402,status:'RESOURCE_EXHAUSTED',message:'Your prepayment credits are depleted.'}},{status:402}),'payment_required',402],
  [new Response(null,{status:403}),'access_denied',403],
  [new Response(null,{status:404}),'model_unavailable',404],
  [new Response(null,{status:429}),'quota',429],
  [new Response(null,{status:503}),'unavailable',503],
  [Response.json({promptFeedback:{blockReason:'SAFETY'}}),'blocked'],
  [Response.json({candidates:[{finishReason:'SAFETY'}]}),'blocked'],
  [Response.json({candidates:[{finishReason:'MAX_TOKENS'}]}),'truncated'],
  [Response.json({candidates:[]}),'empty'],
 ];
 const responses=cases.map(([response])=>response);
 mockProvider(t,{GEMINI_API_KEY:'test-only-key',GEMINI_MODEL:'gemini-3.5-flash-lite'},async()=>responses.shift());
 const service=new CommentaryService({}),settings=parseSettings({});
 for(const [,status,httpStatus] of cases){
  const line=await compose(service,fact,settings);
  assert.deepEqual(line.gemini,{status,httpStatus,model:'gemini-3.5-flash-lite'});
  assert.equal(line.reaction,null);assert.ok(!JSON.stringify(line).includes('test-only-key'));
 }
});
test('Gemini skips network requests for missing key or malformed model ID',async t=>{
 const fetch=mockProvider(t,{GEMINI_API_KEY:undefined,GEMINI_MODEL:'https://example.test/my-key'},async()=>{throw Error('Unexpected fetch');});
 const service=new CommentaryService({}),settings=parseSettings({});
 assert.equal((await compose(service,fact,settings)).gemini.status,'no_key');
 process.env.GEMINI_API_KEY='test-only-key';
 const {gemini}=await compose(service,fact,settings);
 assert.deepEqual(gemini,{status:'invalid_model',model:null,httpStatus:undefined});
 assert.equal(fetch.mock.callCount(),0);
});
test('Gemini timeouts keep the scripted announcement',async t=>{
 t.mock.method(AbortSignal,'timeout',()=>AbortSignal.abort());
 mockProvider(t,{GEMINI_API_KEY:'test-only-key',GEMINI_MODEL:undefined},async (url,options)=>{
  options.signal.throwIfAborted();
 });
 const line=await compose(new CommentaryService({}),fact,parseSettings({}));
 assert.equal(line.gemini.status,'timeout');assert.equal(line.text,line.script);assert.equal(line.reaction,null);
});
test('ElevenLabs uses a configured licensed voice and Hindi language',async t=>{
 const line='नंबर पाँच';
 const settings=parseSettings({language:'hi',voiceProvider:'elevenlabs',voiceStyle:'licensed'});
 assert.equal(settings.voiceDelivery,'fast');
 assert.throws(()=>parseSettings({voiceDelivery:'eleven_unrecognized'}),/Fast or Expressive/);
 mockProvider(t,{ELEVENLABS_API_KEY:'test-only-key',COMMENTARY_ELEVEN_VOICE_LICENSED:'licensed-test'},async(url,options)=>{
  assert.match(url,/licensed-test/);assert.equal(options.headers['xi-api-key'],'test-only-key');
  assert.deepEqual(JSON.parse(options.body),{text:line,language_code:'hi',model_id:'eleven_flash_v2_5'});
  return new Response(Uint8Array.from([1,2,3]),{headers:{'content-type':'audio/mpeg'}});
 });
 assert.deepEqual(await synthesizeCommentarySpeech(line,settings,'warmly'),{status:'generated',model:'eleven_flash_v2_5',audio:Buffer.from([1,2,3])});
});
test('Expressive renders Hindi with a trusted cue and rejects invalid cloud audio',async t=>{
 const settings=parseSettings({language:'hi',voiceProvider:'elevenlabs',voiceDelivery:'expressive'});
 const replies=[new Response(Uint8Array.from([1,2,3]),{headers:{'content-type':'audio/mpeg'}}),Response.json({unexpected:'test-only-key'}),new Response(null,{status:429})];
 const fetch=mockProvider(t,{ELEVENLABS_API_KEY:'test-only-key',COMMENTARY_ELEVEN_VOICE_HI_IN:'hindi-test'},async(url,options)=>{
  assert.match(url,/\/hindi-test\?/);
  assert.deepEqual(JSON.parse(options.body),{text:'[excited] मीरा ने Full House जीता! shouts',model_id:'eleven_v3',language_code:'hi',voice_settings:{stability:0.5}});
  return replies.shift();
 });
 const render=()=>synthesizeCommentarySpeech('मीरा ने Full House जीता! [shouts]',settings,'excited');
 assert.deepEqual(await render(),{status:'generated',model:'eleven_v3',audio:Buffer.from([1,2,3])});
 assert.deepEqual(await render(),{status:'unavailable',model:'eleven_v3'});
 assert.deepEqual(await render(),{status:'rejected',model:'eleven_v3',httpStatus:429});
 assert.equal(fetch.mock.callCount(),3);
});

test('scripted narration does not call Gemini when paid providers are disabled',async t=>{
 const fetch=mockProvider(t,{GEMINI_API_KEY:'test-only-key'},async()=>{throw Error('Unexpected fetch');});
 const line=await new CommentaryService({}).compose(fact,parseSettings({}),false);
 assert.equal(line.gemini.status,'no_key');
 assert.equal(line.text,line.script);
 assert.equal(fetch.mock.callCount(),0);
});
