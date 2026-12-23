import test from 'node:test';import assert from 'node:assert/strict';
import {focusShortcut,gameFocusSupported} from '../../js/game-focus.js';
test('only Android and desktop: iPhone/iPod, mobile/desktop iPad and other mobile platforms excluded',()=>{
 for(const nav of [
  {userAgent:'Mozilla/5.0 (iPhone; CPU iPhone OS 18_0 like Mac OS X) CriOS/141 Mobile',platform:'iPhone',maxTouchPoints:5},
  {userAgent:'iPod touch Safari Mobile',platform:'iPod'},
  {userAgent:'Mozilla/5.0 (iPad; CPU OS 18_0 like Mac OS X)',platform:'iPad',maxTouchPoints:5},
  {userAgent:'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15) Safari/605',platform:'MacIntel',maxTouchPoints:5},
  {userAgentData:{platform:'iOS'}},{userAgent:'Mozilla/5.0 (Mobile; KaiOS)'},
  {userAgent:'Nokia E71; SymbianOS'},{userAgent:'Mozilla/5.0 (Linux; Tizen) SMART-TV'},
  {userAgent:'Unknown',userAgentData:{platform:'Linux',mobile:true}},{userAgent:'unidentified browser'}
 ]) assert.equal(gameFocusSupported(nav),false);
 for(const nav of [{userAgent:'Mozilla/5.0 (Linux; Android 15) Mobile Safari',platform:'Linux',maxTouchPoints:5},
  {userAgent:'Mobile',userAgentData:{platform:'Android'}},
  {userAgent:'Mozilla/5.0 (Windows NT 10.0)',platform:'Win32',maxTouchPoints:10},
  {userAgent:'Macintosh Safari',platform:'MacIntel',maxTouchPoints:0},{userAgent:'Linux x86_64'}])assert.equal(gameFocusSupported(nav),true);
});
test('shortcuts ignore modifiers, repeats, IME and prior handling',()=>{
 assert.equal(focusShortcut({key:'f'}),'toggle');assert.equal(focusShortcut({key:'F'}),'toggle');assert.equal(focusShortcut({key:'Escape'}),'exit');
 for(const prop of ['defaultPrevented','repeat','isComposing','altKey','ctrlKey','metaKey','shiftKey'])assert.equal(focusShortcut({key:'f',[prop]:true}),'');
 assert.equal(focusShortcut({key:'f',keyCode:229}),'');for(const key of ['Enter',' ','F11','Backspace','Tab'])assert.equal(focusShortcut({key}),'');
});
