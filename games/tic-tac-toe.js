
const LINES=[[0,1,2],[3,4,5],[6,7,8],[0,3,6],[1,4,7],[2,5,8],[0,4,8],[2,4,6]];
const boardEl=document.getElementById('board');
const statusEl=document.getElementById('status');
const score={p:0,d:0,b:0};
let cells,state,over,botTimer;

function build(){
  clearTimeout(botTimer); boardEl.innerHTML='';
  cells=[...Array(9)].map((_,i)=>{
    const c=document.createElement('button');
    c.className='cell'; c.setAttribute('aria-label','Клетка '+(i+1));
    c.addEventListener('click',()=>playerMove(i));
    boardEl.appendChild(c); return c;
  });
  state=Array(9).fill(null); over=false;
  statusEl.textContent='Твой ход';
}
function mark(i,who){
  state[i]=who; cells[i].textContent=who==='X'?'✕':'◯';
  cells[i].classList.add(who.toLowerCase()); cells[i].disabled=true;
}
function winner(s){
  for(const l of LINES){const [a,b,c]=l; if(s[a]&&s[a]===s[b]&&s[a]===s[c]) return {who:s[a],line:l}}
  return null;
}
function finish(){
  const w=winner(state);
  if(w){
    over=true; w.line.forEach(i=>cells[i].classList.add('win'));
    cells.forEach(c=>c.disabled=true);
    if(w.who==='X'){score.p++;statusEl.textContent='Ты победил! 🎉'}
    else{score.b++;statusEl.textContent='Бот победил 😈'}
  } else if(state.every(Boolean)){
    over=true; score.d++; statusEl.textContent='Ничья 🤝';
  }
  if(over){
    sp.textContent=score.p; sd.textContent=score.d; sb.textContent=score.b;
  }
  return over;
}
function findSpot(who){
  for(const [a,b,c] of LINES){
    const row=[state[a],state[b],state[c]];
    if(row.filter(v=>v===who).length===2&&row.includes(null)) return [a,b,c][row.indexOf(null)];
  }
  return -1;
}
function botMove(){
  if(over) return;
  let i=findSpot('O');
  if(i<0) i=findSpot('X');
  if(i<0&&!state[4]) i=4;
  if(i<0){
    const free=state.map((v,k)=>v?null:k).filter(v=>v!==null);
    i=free[Math.floor(Math.random()*free.length)];
  }
  mark(i,'O');
  if(!finish()) statusEl.textContent='Твой ход';
}
function playerMove(i){
  if(over||state[i]) return;
  mark(i,'X');
  if(finish()) return;
  statusEl.textContent='Бот думает…';
  cells.forEach(c=>c.disabled=true);
  botTimer=setTimeout(()=>{
    botMove();
    if(!over) cells.forEach((c,k)=>c.disabled=!!state[k]);
  },450);
}
document.getElementById('again').addEventListener('click',build);
build();
