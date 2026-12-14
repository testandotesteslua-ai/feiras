import test from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
const html=readFileSync(new URL('../index.html',import.meta.url),'utf8');
const codigo=html.slice(html.indexOf('async function salvarImagemMarca'),html.indexOf('function desenhaFotos()'));
test('logo, substituição e galeria persistem na linha da marca antes da atualização visual',async()=>{
  const linha={id:5,logo_url:null,fotos:[]}, S={marca:{...linha}};
  const sb={from(tabela){
    assert.equal(tabela,'marcas');
    return {update(campos){return {eq(k,v){
      assert.equal(linha[k],v);
      return {select(){return {single(){Object.assign(linha,campos);return {data:campos}}}}};
    }}}};
  }};
  const salvar=Function('S','sb',codigo+';return salvarImagemMarca')(S,sb);
  for(const logo_url of ['a','b']){
    await salvar(S.marca,{logo_url});
    assert.equal(S.logo,logo_url);
    assert.equal(S.marca.logo_url,logo_url);
  }
  await salvar(S.marca,{fotos:['a','b','c']});
  assert.deepEqual(S.marca,linha);
  assert.deepEqual(S.fotos,linha.fotos);
  sb.from=()=>{throw Error('falha')};
  await assert.rejects(salvar(S.marca,{logo_url:'c'}),/falha/);
  assert.equal(S.logo,'b');
});
