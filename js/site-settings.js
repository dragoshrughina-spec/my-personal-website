
import {initializeApp} from 'https://www.gstatic.com/firebasejs/11.10.0/firebase-app.js';
import {getDatabase,ref,onValue,set} from 'https://www.gstatic.com/firebasejs/11.10.0/firebase-database.js';
const app=initializeApp({apiKey:'AIzaSyDcsvb23Ew8ujucXauYVXUrovoUkzgT760',authDomain:'ndnmdnm-4a4da.firebaseapp.com',databaseURL:'https://ndnmdnm-4a4da-default-rtdb.europe-west1.firebasedatabase.app',projectId:'ndnmdnm-4a4da',appId:'1:992915207854:web:8701cd5e381d00e0031f3f'},'cms'); const site=ref(getDatabase(app),'site');
onValue(site,s=>{const v=s.val();if(!v)return;document.getElementById('siteTitle').textContent=v.title;document.getElementById('siteDescription').textContent=v.description;if(/^#[0-9a-f]{6}$/i.test(v.color))document.documentElement.style.setProperty('--lilac',v.color);},e=>console.warn('CMS',e));
