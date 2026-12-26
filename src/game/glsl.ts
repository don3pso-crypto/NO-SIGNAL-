/** GLSL library + physically-based surface materials for Variant A (misty conifer forest). */
import * as THREE from "three";

export const COMMON = /* glsl */ `
precision highp float; precision highp int; precision highp sampler2D; precision highp sampler2DArray; precision highp sampler2DShadow;
#define PI 3.14159265
uniform vec3 uCam; uniform float uTime, uFrame;
uniform vec3 uSunDir, uSunCol, uSkyAmb, uSunAmb, uBounce;
uniform sampler2DShadow uShadow; uniform mat4 uSM[3]; uniform float uShOn; uniform vec3 uShTex;
uniform sampler2D uNoise, uSky; uniform vec4 uWind; uniform float uWet, uSkyRot, uFogLoc;
uniform sampler2D uShadowD; uniform float uPcss, uPbr;
#ifndef VERT
layout(location=0) out vec4 o;
#ifdef GBUF
layout(location=1) out vec4 oG;
#endif
#endif
// octahedral normal packing for the thin G-buffer
vec2 octN(vec3 n){n/=abs(n.x)+abs(n.y)+abs(n.z);vec2 e=n.xz;if(n.y<0.)e=(1.-abs(e.yx))*vec2(e.x>=0.?1.:-1.,e.y>=0.?1.:-1.);return e*.5+.5;}
vec3 octD(vec2 e){e=e*2.-1.;vec3 n=vec3(e.x,1.-abs(e.x)-abs(e.y),e.y);float t=clamp(-n.y,0.,1.);n.x+=n.x>=0.?-t:t;n.z+=n.z>=0.?-t:t;return normalize(n);}
#if defined(GBUF) && !defined(VERT)
// normal, roughness (6 bit), indirect-light fraction (4 bit), sky-reflection weight that SSR may replace
void gbuf(vec3 N,float r,float af,float rw){oG=vec4(octN(N),floor(clamp(r,0.,1.)*63.)*16.+floor(clamp(af,0.,1.)*15.+.5),rw);}
#else
void gbuf(vec3 N,float r,float af,float rw){}
#endif

float ign(vec2 p){p+=5.588238*mod(uFrame,64.);return fract(52.9829189*fract(dot(p,vec2(.06711056,.00583715))));}
vec3 toLin(vec3 c){return c*(c*(c*.305306+.682171)+.012523);}
float lum(vec3 c){return dot(c,vec3(.2126,.7152,.0722));}
float sat(float x){return clamp(x,0.,1.);}

// HDRI lookup rotated so the bright cloud bank matches directional sun
vec3 skyTex(vec3 d, float lod){
  vec2 u=vec2((atan(d.z,d.x)+uSkyRot)*.15915494+.5, min(acos(clamp(d.y,-1.,1.))*.31830989*1.9104478, .994));
  return max((exp2(textureLod(uSky,u,lod).rgb*6.8202)-1.)*.125, vec3(0.));
}

// Hemisphere sky irradiance (E/PI): cool sky above, warm forest-floor bounce below, soft bright-cloud lobe toward sun
vec3 irr(vec3 n){
  float w = clamp(n.y*.5+.5, 0., 1.);
  vec3 sky = mix(uBounce, uSkyAmb, w*w*.55 + w*.45);
  return sky + uSunAmb * pow(max(dot(n, uSunDir), 0.), 2.5);
}

float shRaw(vec3 p){
  if(uShOn<.5) return 1.;
  for(int c=0;c<3;c++){
    vec3 q=(uSM[c]*vec4(p,1.)).xyz;
    if(q.x>.015&&q.y>.015&&q.x<.985&&q.y<.985&&q.z<1.) return texture(uShadow,vec3((q.x+float(c))/3.,q.y,q.z-.00035));
  }
  return 1.;
}

float shadowAt(vec3 p, vec3 n, float rot, int taps){
  if(uShOn<.5) return 1.;
  for(int c=0;c<3;c++){
    float texel = c==0 ? uShTex.x : (c==1 ? uShTex.y : uShTex.z);
    vec3 q=(uSM[c]*vec4(p + n*(texel*2.4), 1.)).xyz;
    if(q.x>.015&&q.y>.015&&q.x<.985&&q.y<.985&&q.z<1.){
      float s=0., a=rot*6.28318;
      float radW = c==0 ? 2.6 : (c==1 ? 2.3 : 1.8);
      float radiusUV = radW / 2048.0;
      float bias = texel * 0.000009 + 0.00025;
      if(uPcss>.5){
        // PCSS: blocker search (blockers up to ~30 m away), then penumbra = distance x sun angular size (0.53 deg)
        float w2=texel*2048., sUV=clamp(.28/w2, 1.5/2048., 14./2048.), bl=0., nb=0.;
        for(int i=0;i<8;i++){
          float k=sqrt((float(i)+.5)/8.), t=a+float(i)*2.39996;
          vec2 ob=clamp(q.xy+vec2(cos(t),sin(t))*k*sUV, vec2(.004), vec2(.996));
          float dz=texture(uShadowD, vec2((ob.x+float(c))/3., ob.y)).r;
          if(dz<q.z-bias*2.){bl+=dz;nb+=1.;}
        }
        if(nb<.5) return 1.;
        float pen=(q.z-bl/nb)*700.*.0093;
        radiusUV=clamp(pen/w2, .9/2048., sUV);
      }
      for(int i=0;i<16;i++){
        if(i>=taps) break;
        float k=sqrt((float(i)+.5)/float(taps)), t=a+float(i)*2.39996;
        vec2 o=clamp(q.xy+vec2(cos(t),sin(t))*k*radiusUV, vec2(.004), vec2(.996));
        s+=texture(uShadow, vec3((o.x+float(c))/3., o.y, q.z - bias));
      }
      s/=float(taps);
      if(c==2){ float e=max(abs(q.x-.5),abs(q.y-.5))*2.; s=mix(s,1.,smoothstep(.8,.97,e)); }
      return s;
    }
  }
  return 1.;
}

// Cook-Torrance specular approximation, well-behaved at grazing angles
float specTerm(vec3 N, vec3 V, vec3 L, float r, float f0){
  vec3 H=normalize(V+L); float nh=max(dot(N,H),0.), nv=max(dot(N,V),.05), nl=max(dot(N,L),0.), vh=max(dot(V,H),0.);
  float a=max(r*r,.0025), a2=a*a, d=nh*nh*(a2-1.)+1.;
  float D=a2/(PI*d*d);
  float k=(r+1.)*(r+1.)*.125, Gv=nv/(nv*(1.-k)+k), Gl=nl/(nl*(1.-k)+k);
  float F=f0+(1.-f0)*pow(1.-vh,5.);
  return min(D*Gv*Gl*F*0.25/max(nv,0.05), 8.0);
}

// Environment reflection seen along R for a surface of roughness r (identical in the scene shaders and in SSR fallback)
vec3 envR(vec3 R, float r){
  if(uPbr>.5) return mix(uSkyAmb*1.35, skyTex(R, 2.2+r*9.5)*.55, .55*(1.-.35*r));
  return mix(uSkyAmb*1.35, skyTex(R, 3.5+r*12.)*.55, .55);
}
vec3 shade(vec3 a, vec3 N, vec3 V, float r, float ao, float sh, vec3 E){
  float nl=max(dot(N,uSunDir),0.);
  vec3 c = a * uSunCol * nl * sh;
  // Indirect diffuse from sky/ground bounce (AO modulates it)
  vec3 amb = a * E * ao;
  c += amb;
  // Direct sun specular
  c += uSunCol * specTerm(N,V,uSunDir,r,.04) * sh * nl * (.65 + .35*sat(lum(a)*3.));
  float rw=0.;
  if(uPbr>.5){
    // PBR+: split-sum environment specular for every roughness, energy taken out of the diffuse, specular occlusion
    float nv=max(dot(N,V),.05);
    vec4 q=r*vec4(-1.,-.0275,-.572,.022)+vec4(1.,.0425,1.04,-.04);
    float a004=min(q.x*q.x,exp2(-9.28*nv))*q.x+q.y; vec2 AB=vec2(-1.04,1.04)*a004+q.zw;
    float Fs=.04*AB.x+AB.y, so=sat(pow(nv+ao,exp2(-16.*r-1.))-1.+ao);
    rw=Fs*so;
    vec3 R=reflect(-V,N); R.y=abs(R.y);
    c*=1.-Fs*.85; amb*=1.-Fs*.85;
    vec3 e=envR(normalize(R),r)*rw;
    c+=e; amb+=e;
  } else if(r < .66){
    // Wet / glossy surfaces reflect sky
    vec3 R=reflect(-V,N); R.y = abs(R.y);
    float nv=max(dot(N,V),.05), f0=.04, F=f0+.96*pow(1.-nv,5.);
    rw = F * ao * ao * (1.0 - r) * 0.85;
    vec3 e = envR(normalize(R), r) * rw;
    c += e; amb += e;
  }
  gbuf(N, r, lum(amb)/max(lum(c),1e-5), rw);
  return c;
}

// Foliage: two-sided diffuse wrap, AO-shaded canopy ambient, directional forward-scatter translucency, waxy needle specular
vec3 leaf(vec3 a, vec3 N, vec3 V, float ao, float sh, float tr){
  float nl=dot(N,uSunDir);
  float wrap=sat((nl+.3)/1.3);
  float sunReach = sh * mix(.18, 1., ao);
  vec3 col = a * uSunCol * wrap * sunReach * .85;
  vec3 amb = a * irr(N) * (ao*ao*.62 + ao*.38);
  col += amb;
  float fwd = pow(max(dot(-V,uSunDir),0.), 4.5);
  float back = max(-nl, 0.);
  col += a * vec3(1.1,1.25,.45) * uSunCol * sunReach * tr * (fwd*.15 + back*.025);
  if(nl > 0. || dot(V,uSunDir)>0.) col += uSunCol * specTerm(N,V,uSunDir,.38,.03) * sunReach * tr * .32;
  gbuf(N, .7, lum(amb)/max(lum(col),1e-5), 0.);
  return col;
}
`;

const TBN = /* glsl */ `mat3 cotan(vec3 N,vec3 p,vec2 uv){vec3 a=dFdx(p),b=dFdy(p);vec2 c=dFdx(uv),d=dFdy(uv);vec3 q=cross(b,N),w=cross(N,a);vec3 T=q*c.x+w*d.x,B=q*c.y+w*d.y;float m=inversesqrt(max(max(dot(T,T),dot(B,B)),1e-12));return mat3(T*m,-B*m,N);}
`;
const VS = /* glsl */ `uniform mat4 modelMatrix, viewMatrix, projectionMatrix;`;

const ROAD = /* glsl */ `
void roadSurf(float rd,float al,vec2 dx,vec2 dy,float dist,inout vec3 c,inout vec3 n,inout float r,float k){
  vec2 uv=vec2(rd,al); vec4 w=texture(uNoise,uv/16.), w2=texture(uNoise,uv/64.);
  vec3 a=toLin(textureGrad(uMC,vec3(uv*.390625,7.),dx*.390625,dy*.390625).rgb), m=textureGrad(uMN,vec3(uv*.390625,7.),dx*.390625,dy*.390625).rgb;
  m.xy=m.xy*2.-1.;
  float an=dot(a,vec3(.333)); a=mix(a,vec3(an),0.18)*mix(.78,1.12,w2.g)*vec3(1.02,1.,0.99);
  // longitudinal traffic grime & patch repairs break the tiling rhythm
  a*=1.-.12*smoothstep(.55,.9,texture(uNoise,vec2(rd*.06,al*.004)).g);
  a*= .93+.13*texture(uNoise,vec2(al*.013,rd*.11)).r;
  float ad=abs(rd);
  // tyre tracks (slightly smoother, darker lanes)
  a*=1.-.13*(1.-smoothstep(.15,.8,abs(ad-1.45)))+.03*w.b;
  // faded paint markings (heavily worn, chipped by aggregate noise)
  float mk=(1.-smoothstep(.05,.075,ad))*step(fract(al/9.),.36)+(1.-smoothstep(.045,.07,abs(ad-3.05)));
  mk*=smoothstep(.5,.78,w.r*.7+w2.b*.4)*smoothstep(.35,.75,texture(uNoise,uv*1.7).g);
  a=mix(a,vec3(.40,.395,.36),sat(mk)*.5);
  // small real puddles in ruts, damp sheen elsewhere
  float pd=smoothstep(.64,.77,w2.r*.7+w.g*.36)*uWet*(1.-smoothstep(3.3,4.5,ad))*smoothstep(.35,.8,texture(uNoise,uv/3.7).b);
  a*=1.-.34*max(pd,uWet*.18);
  n.xy*=mix(1.,.3,pd); n.xy*=mix(1.,.55,uWet*(1.-pd));
  c=mix(c,a,k); n=mix(n,normalize(vec3(n.x,n.y,1.)),k); r=mix(r,mix(.88-.18*uWet,.24,pd),k);
}
`;

/* ---------------------------------------------------------------- terrain */
const TERRAIN_V = /* glsl */ `${VS}
in vec3 position; in vec4 aN; in vec2 aR; in vec4 aX; out vec3 vP; out vec4 vN; out vec2 vR; out vec4 vX;
void main(){vec4 w=modelMatrix*vec4(position,1.);vP=w.xyz;vN=aN;vR=aR;vX=aX;gl_Position=projectionMatrix*viewMatrix*w;}`;

const TERRAIN_F = /* glsl */ `${COMMON}
uniform sampler2DArray uMC,uMN; in vec3 vP; in vec4 vN; in vec2 vR; in vec4 vX;
vec3 gC,gN;float gH,gR;vec2 P,DX,DY;float FAR;
void tx(float L,float s,out vec3 c,out vec3 n){
  vec3 a=vec3(0.),b=a,na=a,nb=a;
  if(FAR<.98){a=textureGrad(uMC,vec3(P*s,L),DX*s,DY*s).rgb;na=textureGrad(uMN,vec3(P*s,L),DX*s,DY*s).rgb;}
  if(FAR>.02){float q=.0859375;vec2 p2=vec2(P.y,-P.x)*q;b=textureGrad(uMC,vec3(p2,L),vec2(DX.y,-DX.x)*q,vec2(DY.y,-DY.x)*q).rgb;nb=textureGrad(uMN,vec3(p2,L),vec2(DX.y,-DX.x)*q,vec2(DY.y,-DY.x)*q).rgb;vec2 t=nb.xy*2.-1.;nb.xy=vec2(t.y,-t.x)*.5+.5;}
  c=toLin(mix(a,b,FAR));n=mix(na,nb,FAR);n.xy=n.xy*2.-1.;
}
void add(float L,float w,float s,vec3 T,float r){if(w<.015)return;vec3 c,n;tx(L,s,c,n);float h=n.z*.55+w,k=smoothstep(gH-.15,gH+.15,h)*min(1.,w*4.);gC=mix(gC,c*T,k);gN=mix(gN,n,k);gR=mix(gR,r,k);gH=mix(gH,h,k);}
void main(){
  P=vP.xz; DX=dFdx(P); DY=dFdy(P); vec3 V=uCam-vP; float dist=length(V); V/=dist; FAR=smoothstep(12.,60.,dist);
  vec3 N=normalize(vN.xyz); float sl=1.-N.y, F=vN.w;
  vec4 n1=texture(uNoise,P/210.), n2=texture(uNoise,P/27.), n3=texture(uNoise,P/6.5);
  float hw=vX.z*6.375-2.;
  // Base forest litter: humus and brown needles (dark, physical albedo)
  {vec3 c,n; float a=smoothstep(.35,.68,n2.r*.55+n1.g*.5);
   if(a<.5){tx(2.,.44,c,n); gC=c*vec3(.56,.7,.42);}else{tx(1.,.42,c,n); gC=c*vec3(.58,.6,.48);}
   gN=n; gH=n.z*.55+.3; gR=.95;}
  // Moss carpet — olive moss on mossy ground texture (L=2 forrest_ground_01), not bright yellow
  float mossW = smoothstep(.22,.58,n1.r*.45+n2.b*.5+(F-.35)*.55);
  add(2., mossW*.98, .45, mix(vec3(.35,.48,.25),vec3(.42,.54,.29),n3.r), .97);
  // Needle duff & mud patches (desaturate autumn leaves L0 away from orange)
  {vec3 c,n; tx(0.,.45,c,n); float l=dot(c,vec3(.33)); c=mix(c,vec3(l)*vec3(1.12,1.,.88),.6);
   float dw=smoothstep(.62,.8,n1.b*.6+n2.g*.4)*(1.-F*.3)*.55;
   if(dw>.015){float h=n.z*.55+.25, k=smoothstep(gH-.18,gH+.18,h); gC=mix(gC,c*.72,k); gN=mix(gN,n,k*.5); gR=mix(gR,.94,k);} }
  add(8.,max(smoothstep(.66,.8,n1.g*.6+n3.r*.3)*.65,vX.y*.7*smoothstep(.4,.6,n2.g)),.5,vec3(.9,.86,.82),.82);
  float shr=1.-smoothstep(.4,2.2,hw+(n2.r-.5)*2.2);
  float rdE=abs(vR.x)+(n2.r-.5)*1.8+(n3.g-.5)*1.1;
  // Gravel shoulder / verge (L=6 grey pebbles) + rock material on steep banks
  add(6.,max(shr*.85,(1.-smoothstep(3.4,5.4,rdE))*.92),.34,vec3(.88,.88,.85),.9);
  add(5.,(1.-smoothstep(2.6,5.5,rdE))*.28,.35,vec3(.85,.88,.8),.92);

  // Cliffs & rocky embankments
  float cl=smoothstep(.16,.32,sl+(n2.b-.5)*.1+(n3.b-.5)*.04);
  if(cl>.02){
    vec2 w=N.xz*N.xz; w/=w.x+w.y+1e-4; w=smoothstep(.25,.75,w); vec3 c=vec3(0.),n=vec3(0.);
    for(int i=0;i<2;i++){float k=i==0?w.x:w.y;if(k<.04)continue;vec2 q=i==0?vP.zy:vP.xy;q.y=-q.y;vec2 dx=dFdx(q),dy=dFdy(q);
      vec3 a=textureGrad(uMC,vec3(q*.09,4.),dx*.09,dy*.09).rgb,b=textureGrad(uMC,vec3(q*.31,5.),dx*.31,dy*.31).rgb;
      vec3 na=textureGrad(uMN,vec3(q*.09,4.),dx*.09,dy*.09).rgb,nb=textureGrad(uMN,vec3(q*.31,5.),dx*.31,dy*.31).rgb;
      float nr=1.-smoothstep(14.,80.,dist);vec3 rc=mix(toLin(a)*vec3(.78,.8,.8),toLin(b)*vec3(.85,.87,.85),.25+.35*nr);vec2 nn=(na.xy*2.-1.)*.9+(nb.xy*2.-1.)*.45*nr;
      c+=rc*k;n+=(i==0?vec3(0.,nn.y,nn.x):vec3(nn.x,nn.y,0.))*k;}
    N=normalize(mix(N,N+n,cl));
    float mossy=smoothstep(.5,.82,normalize(N+n).y)*.6;c=mix(c,c*vec3(.42,.62,.24),mossy);
    gC=mix(gC,c*.72,cl); gR=mix(gR,.85,cl);
  }
  float wr=vR.x>50.?0.:(1.-smoothstep(3.3,3.95,abs(vR.x)+(n2.g-.45)*1.1+(n3.r-.5)*.55));
  if(wr>.01) roadSurf(vR.x,vR.y,dFdx(vR),dFdy(vR),dist,gC,gN,gR,wr);
  // Dirt forest tracks (просёлки): sandy soil, twin muddy ruts, damp peat
  float dk=vX.w;
  if(dk>.03){
    float ddx=texture(uMN,vec3(P*1.1,8.)).x*2.-1., ddz=texture(uMN,vec3(P*1.1,8.)).y*2.-1.;
    vec3 dc=toLin(textureGrad(uMC,vec3(P*.42,8.),dFdx(P)*.42,dFdy(P)*.42).rgb);
    vec3 gc=toLin(textureGrad(uMC,vec3(P*.45,6.),dFdx(P)*.45,dFdy(P)*.45).rgb);
    float pathc=smoothstep(.22,.88,dk);
    float rut=(1.-smoothstep(.12,.38,abs(dk-.46)))*pathc;
    vec3 soil=mix(gc*vec3(.78,.74,.62),dc*vec3(1.05,1.0,.94),pathc*.7);
    soil=mix(soil,dc*vec3(.42,.4,.38),rut*.65);
    gC=mix(gC,soil,smoothstep(.05,.45,dk));
    gN.xy=mix(gN.xy,vec2(ddx,ddz)*.7,smoothstep(.1,.5,dk)); gR=mix(gR,.94,pathc);
  }
  // Bog peat margins darker and wetter near water
  float bogW=(1.-smoothstep(1.2,3.6,hw))*(1.-wr);
  gC=mix(gC,gC*vec3(.55,.62,.38),bogW*.55);

  // Damp banks and road ditches darker
  float dmp=1.-smoothstep(.0,.6,hw); gC*=1.-.45*dmp; gR=mix(gR,.3,dmp*.85);
  float rdamp=(1.-smoothstep(3.6,5.2,abs(vR.x)+(n2.b-.5)*.8))*uWet*.4; gC*=1.-.32*rdamp;

  // Subtle macro hue variation (earthy, no yellow cast)
  gC*=mix(vec3(.88,.96,.84),vec3(1.08,1.02,.92),n1.b)*(.86+.26*n1.a);
  gC=mix(gC,vec3(.022,.03,.012),smoothstep(.45,.85,F)*smoothstep(320.,900.,dist)*.8*(1.-cl));
  vec3 Ng=normalize(N+vec3(gN.x,0.,-gN.y)*1.25);
  // Forest canopy occludes a large fraction of sky ambient on forest floor
  float skyOpen=mix(1.,.45,smoothstep(.2,.95,F));
  float ao=vX.x*mix(.55,1.,smoothstep(.0,.45,gN.z));
  float sh=shadowAt(vP,N,ign(gl_FragCoord.xy),10);
  vec3 E=irr(Ng)*skyOpen;
  o=vec4(shade(gC,Ng,V,gR,ao,sh,E),1.);
}`.replace("uniform sampler2DArray uMC,uMN;", "uniform sampler2DArray uMC,uMN;" + ROAD);

/* ------------------------------------------------------------------ trees */
/** Per-instance individuality (girth + slight lean). Affine, so the impostor can undo it exactly for its view ray. */
const TREE_FORM = /* glsl */ `
vec3 form(float a,float b){return vec3(.9+.22*fract(a*5.3+b*3.1),.02*fract(b*7.7)*vec2(cos(a*43.),sin(a*43.)));}`;
/** Tree albedo shared by the near shader and the impostor bake: identical colour at every distance */
export const TREE_ALBEDO = /* glsl */ `
vec3 tToLin(vec3 c){return c*(c*(c*.305306+.682171)+.012523);}
vec3 needleC(vec3 t,float tone){return tToLin(t)*mix(vec3(.84,.88,1.02),vec3(1.08,1.03,1.04),tone);}
// tone 0: grey plated bark, 1: the thin flaking orange bark of an upper Scots pine trunk
vec3 barkC(vec3 t,float tone,float hy){vec3 l=tToLin(t);vec3 g=l*mix(vec3(.60,.55,.49),vec3(.86,.79,.71),hy);
 vec3 r=vec3(.27,.128,.058)*clamp(dot(l,vec3(.2126,.7152,.0722))*22.,.4,1.9);return mix(g,r,tone);}
// alpha with mip compensation (averaged mips would thin the crown out) and removal of cards seen edge-on
float needleA(float a,vec2 uv,vec3 gn,vec3 v){vec2 d=fwidth(uv)*2048.;float l=max(0.,log2(max(max(d.x,d.y),1e-4)));return a*(1.+l*.12)*smoothstep(.03,.24,abs(dot(gn,v)));}
`;
/** Needle lighting shared by both LODs. hy: 0 ground .. 1 top; dist fades from shadow map to baked occlusion */
const TREE_LIT = /* glsl */ `
vec3 treeTint(float r){return mix(vec3(.62,.71,.70),vec3(.90,.95,.90),r)*vec3(.97,1.,1.04);}
// hash noise at needle scale: breaks the smooth card into individual needles up close
float nHash(vec2 c){return fract(sin(dot(c,vec2(12.9898,78.233)))*43758.5453);}
vec3 needles(vec3 al,vec3 N,vec3 V,float ao,float sh,float hy,float dist){
 ao*=mix(.5,1.,smoothstep(.0,.55,hy)); // neighbours close the sky around the lower crown
 sh*=mix(.72,1.,sat(dot(N,uSunDir)*.8+.55));
 sh*=mix(1.,.3+.7*ao,smoothstep(230.,420.,dist));
 // light bounced between needles: shaded sides of a real crown stay readable, never black
 vec3 c=leaf(al,N,V,ao,sh,.5)+al*(uSkyAmb*(1.15+.35*N.y)+uBounce*.6)*(.3+.7*ao);
 // transmission: needles glow when the sun is behind the crown (contre-jour)
 c+=al*uSunCol*pow(sat(dot(-V,uSunDir)),3.)*sh*.34*(.45+.55*ao);
 return c;
}`;

/* --------------------------------------------------------------- impostor */
const IMP_FN = /* glsl */ `
vec3 hD(vec2 e){vec2 p=vec2(e.x+e.y,e.x-e.y)*.5;return normalize(vec3(p.x,1.-abs(p.x)-abs(p.y),p.y));}
vec2 hE(vec3 d){d/=abs(d.x)+abs(d.y)+abs(d.z);return vec2(d.x+d.z,d.x-d.z);}`;
const IMP_V = (sh: boolean) => /* glsl */ `${VS}
precision highp float;uniform vec3 uCam,uSunDir;uniform vec2 uNear;uniform float uTime,uFarKeep,uFarR;uniform vec4 uWind;uniform vec4 uTI[8];
in vec3 position; in vec4 iA,iB; ${IMP_FN}${TREE_FORM}
out vec4 vAB; out vec2 vC; out vec4 vP; flat out vec4 vF,vG,vS,vI; flat out vec2 vS2; flat out vec4 vW; flat out vec3 vB; flat out float vZ;
void main(){
 int ty=int(iB.y+.5);vec4 T=uTI[ty];float R=T.x,H=T.y,sc=iA.w;vec3 base=(modelMatrix*vec4(iA.xyz,1.)).xyz;
 float cs=cos(iB.x),sn=sin(iB.x);vec3 F=form(iB.z,iB.w);float dist=length(uCam-base-vec3(0.,T.z*sc,0.));
 // camera (or sun) in the tree's own space
 vec3 w0=${sh ? "uSunDir" : "(uCam-base)/sc"};vec3 L=vec3(cs*w0.x-sn*w0.z,w0.y,sn*w0.x+cs*w0.z);L.xz=(L.xz-F.yz*L.y)/F.x;
 ${sh ? "" : "L.y-=T.z;"}
 vec3 Vd=normalize(L);Vd=normalize(vec3(Vd.x,max(Vd.y,.015),Vd.z));vec3 cl=${sh ? "Vd*2000." : "L"};
 vec3 r=normalize(vec3(Vd.z,0.,-Vd.x)),u=cross(Vd,r);float h=H*sqrt(max(0.,1.-Vd.y*Vd.y))+2.*R*Vd.y;
 vec3 q=r*position.x*R+u*position.y*h*.5;
 vec2 g=clamp(hE(Vd)*.5+.5,0.,1.)*7.;vec2 b=min(floor(g),6.),f=g-b;vec2 sB=f.x>f.y?vec2(1.,0.):vec2(0.,1.);
 vW=vec4(1.-max(f.x,f.y),abs(f.x-f.y),min(f.x,f.y),T.w);vF=vec4(b,b+sB);
 vec3 dr=q-cl;
 // uv on the plane of each frame + how far that uv slides per metre of baked depth (parallax)
 vec2 uv[3],sl[3];for(int i=0;i<3;i++){vec2 fr=i==0?b:(i==1?b+sB:b+1.);vec3 d=hD(fr/7.*2.-1.);vec3 ri=normalize(vec3(d.z,0.,-d.x)),ui=cross(d,ri);float hi=H*sqrt(max(0.,1.-d.y*d.y))+2.*R*d.y;
  float t=-dot(cl,d)/dot(dr,d);vec3 X=cl+dr*t;uv[i]=vec2(.5+dot(X,ri)/(2.*R),.5-dot(X,ui)/hi);
  sl[i]=vec2(dot(Vd,ri)/(2.*R),-dot(Vd,ui)/hi)/max(dot(Vd,d),.35);}
 vAB=vec4(uv[0],uv[1]);vC=uv[2];vS=vec4(sl[0],sl[1]);vS2=sl[2];
 vec3 p=vec3(q.x,q.y+T.z,q.z);p.xz=p.xz*F.x+F.yz*p.y;
 vec3 w=vec3(cs*p.x+sn*p.z,p.y,-sn*p.x+cs*p.z)*sc;
 float sway=(q.y+H*.5)/H;w.xz+=uWind.xy*uWind.z*sway*sway*(.12+.07*sin(uTime*1.1+iB.w*6.28+dot(base.xz,vec2(.05))));
 vec3 wp=base+w;vP=vec4(wp,dist);vI=vec4(iB.z,sc,cs,sn);vB=vec3(base.y,H*sc,0.);
 // thin out and dissolve far trees gradually instead of popping them
 float keep=mix(1.,uFarKeep,clamp((dist-540.)/700.,0.,1.));
 float k=clamp((keep*1.12-iB.w)/.12,0.,1.)*(1.-smoothstep(uFarR*.88,uFarR,length(uCam.xz-base.xz)));
 vG=vec4(b+1.,float(ty),${sh ? "1." : "k"});
 bool kill=${sh ? "false" : "dist<uNear.y*.72||k<=0."};
 gl_Position=kill?vec4(2.,2.,2.,1.):projectionMatrix*viewMatrix*vec4(wp,1.);
 vZ=(projectionMatrix*viewMatrix*vec4(uSunDir*sc,0.)).z*.5;
}`;
const IMP_S = /* glsl */ `
uniform sampler2DArray uTC,uTN; in vec4 vAB; in vec2 vC; in vec4 vP; flat in vec4 vF,vG,vS,vI; flat in vec2 vS2; flat in vec4 vW; flat in vec3 vB; flat in float vZ;
vec3 at(vec2 uv,vec2 f){return vec3((f+clamp(uv,.006,.994))*.125,vG.z);}
float ins(vec2 uv){return step(abs(uv.x-.5),.5)*step(abs(uv.y-.5),.5);}
float dep(float d){return (d-.5)*2.*vW.w;}
// Three nearest views, each re-projected through its own depth so needles line up instead of ghosting into a blob
vec4 crown(out vec4 g,out vec3 n){
 vec2 dx=dFdx(vAB.xy)*.125,dy=dFdy(vAB.xy)*.125;
 vec4 na=textureGrad(uTN,at(vAB.xy,vF.xy),dx,dy),nb=textureGrad(uTN,at(vAB.zw,vF.zw),dx,dy),nc=textureGrad(uTN,at(vC,vG.xy),dx,dy);
 vec2 ua=vAB.xy+vS.xy*dep(na.a),ub=vAB.zw+vS.zw*dep(nb.a),uc=vC+vS2*dep(nc.a);
 vec4 a=textureGrad(uTC,at(ua,vF.xy),dx,dy),b=textureGrad(uTC,at(ub,vF.zw),dx,dy),c=textureGrad(uTC,at(uc,vG.xy),dx,dy);
 a.a*=ins(ua)*vW.x;b.a*=ins(ub)*vW.y;c.a*=ins(uc)*vW.z;
 float A=a.a+b.a+c.a;g=na*vW.x+nb*vW.y+nc*vW.z;n=vec3(na.xy*a.a+nb.xy*b.a+nc.xy*c.a,A);
 return vec4((a.rgb*a.a+b.rgb*b.a+c.rgb*c.a)/max(A,1e-3),A);
}
`;
const IMP_F = /* glsl */ `${COMMON}${IMP_S}${IMP_FN}${TREE_LIT} uniform vec2 uNear;
void main(){
 float nz=ign(gl_FragCoord.xy);
 // exact complement of the near model's dither: every pixel shows one LOD or the other, never a hole
 float fade=smoothstep(uNear.y*.72,uNear.y*1.28,vP.w);
 if(nz<1.-fade||fract(nz+.37)>=vG.w)discard;
 vec4 g;vec3 n;vec4 a=crown(g,n);
 float nt=fract(nz*1.618+.21);
 if(a.a<mix(.34+.22*nt,.2+.5*nt,smoothstep(140.,420.,vP.w)))discard;
 vec3 al=toLin(a.rgb)*treeTint(vI.x);
 // frame-space normal -> tree space -> world
 vec2 xy=n.xy/max(n.z,1e-3)*2.-1.;vec3 d=hD((vF.xy*vW.x+vF.zw*vW.y+vG.xy*vW.z)/7.*2.-1.);vec3 ri=normalize(vec3(d.z,0.,-d.x)),ui=cross(d,ri);
 vec3 N=ri*xy.x+ui*xy.y+d*sqrt(max(.02,1.-dot(xy,xy)));N=normalize(vec3(vI.z*N.x+vI.w*N.z,N.y,-vI.w*N.x+vI.z*N.z));
 vec3 V=normalize(uCam-vP.xyz),P=vP.xyz+V*dep(g.a)*vI.y;
 float hy=sat((P.y-vB.x)/vB.y),sh=vP.w<450.?shadowAt(P,N,nz,5):1.;
 o=vec4(needles(al,N,V,g.b,sh,hy,vP.w),1.);
}`;
// Shadow caster with real crown depth: branches shade the branches behind them
const IMP_SH = /* glsl */ `precision highp float;precision highp sampler2DArray;${IMP_S}
out vec4 o;
void main(){vec4 g;vec3 n;vec4 a=crown(g,n);if(a.a<.38)discard;float z=clamp(gl_FragCoord.z+vZ*(dep(g.a)-.3),0.,1.);gl_FragDepth=z;o=vec4(z);}`;

/* ------------------------------------------------------------- near trees */
const TREE_V = /* glsl */ `${VS} precision highp float;
uniform vec3 uCam;uniform float uTime,uH,uCy;uniform vec4 uWind;
in vec3 position; in vec4 normal; in vec2 uv; in vec4 aux; in vec4 iA,iB; ${TREE_FORM}
out vec3 vP,vN; out vec2 vU; out vec4 vX; flat out float vT; flat out float vD;
void main(){float c=cos(iB.x),s=sin(iB.x);vec3 p=position,n=normal.xyz;float fx=max(normal.w,0.),ph=(aux.z+iB.z)*6.2832,t=uTime;
 vec3 F=form(iB.y,iB.z);p.xz=p.xz*F.x+F.yz*p.y;
 vec3 q=vec3(c*p.x+s*p.z,p.y,-s*p.x+c*p.z)*iA.w+iA.xyz;
 float g=.55+.45*sin(t*.8+dot(iA.xz,vec2(.05)));float hy=p.y/uH;
 q.xz+=uWind.xy*uWind.z*(hy*hy*(.12+.07*sin(t*1.1+iB.z*6.28+dot(iA.xz,vec2(.05))))+fx*g*(.05+.05*sin(t*2.3+ph)));
 q+=vec3(sin(t*4.1+ph*3.)*.6,sin(t*3.3+ph*5.)*1.3,cos(t*3.7+ph*2.)*.6)*.022*fx*uWind.z;
 vN=vec3(c*n.x+s*n.z,n.y,-s*n.x+c*n.z);vP=q;vU=uv;vX=vec4(aux.xy,hy,aux.w);vT=iB.z;
 vD=length(uCam-iA.xyz-vec3(0.,uCy*iA.w,0.));gl_Position=projectionMatrix*viewMatrix*vec4(q,1.);}`;
const TREE_F = /* glsl */ `${COMMON}${TBN}${TREE_ALBEDO}${TREE_LIT}
uniform sampler2D uCC,uCN; uniform sampler2DArray uOC,uON; uniform vec2 uNear;
in vec3 vP,vN; in vec2 vU; in vec4 vX; flat in float vT; flat in float vD;
void main(){float nz=ign(gl_FragCoord.xy);
 float L=floor(vX.y*255.+.5);vec3 V=normalize(uCam-vP),N=normalize(vN),gn=normalize(cross(dFdx(vP),dFdy(vP)));
 float fade=1.-smoothstep(uNear.y*.72,uNear.y*1.28,vD),hy=sat(vX.z);
 if(L>200.){
  vec4 t=texture(uCC,vU);float a=needleA(t.a,vU,gn,V);
  if(nz>=fade||a<.32+.2*fract(nz*1.618+.21))discard;
  vec3 m=texture(uCN,vU).xyz*2.-1.;
  // needles roughen the soft crown normal; the volume shading itself is baked into vN
  vec3 nm=normalize(cotan(N,vP,vU)*vec3(m.xy*.9,max(m.z,.35)));
  N=normalize(mix(N,nm,.75));N=normalize(N-V*min(0.,dot(N,V)));
  // needle micro-detail: visible only within a couple of metres, faded out before it can alias
  float fw=length(fwidth(vU))*1400.,mk=1.-smoothstep(.45,.9,fw);
  float mn=nHash(floor(vU*1400.))-.5, mv=nHash(floor(vU*1400.)+17.3)-.5;
  N=normalize(N+vec3(mn,mv,mn*.5)*.42*mk);
  vec3 nc=needleC(t.rgb,vX.w)*treeTint(vT)*(1.+mn*.22*mk);
  // young needles are paler at the tips, old ones darker and bluer
  nc*=mix(vec3(1.08,1.04,.9),vec3(.88,.92,.98),vX.w);
  float sh=shadowAt(vP,N,nz,8);
  o=vec4(needles(nc,N,V,vX.x,sh,hy,0.),1.);
 } else {
  if(nz>=fade)discard;
  vec3 al=barkC(texture(uOC,vec3(vU,L)).rgb,vX.w,hy);
  vec3 m=texture(uON,vec3(vU,L)).xyz*2.-1.;
  N=normalize(cotan(N,vP,vU)*(vec3(m.xy*1.85, max(m.z,.45))));
  float moss=(1.-smoothstep(.0,.16,hy))*smoothstep(.35,.75,texture(uNoise,vP.xz*.7+vP.y*.13).r);
  al=mix(al,vec3(.035,.048,.016),moss*.6);
  float sh=shadowAt(vP,N,nz,8);
  o=vec4(shade(al,N,V,.88,vX.x,sh,irr(N))+al*(uSkyAmb*.8+uBounce*.6)*(.3+.7*vX.x),1.);
 }
}`;

/* ------------------------------------------------------- rocks/props/ferns */
const OBJ_V = /* glsl */ `${VS} precision highp float;
uniform vec3 uCam;uniform float uTime,uCut;uniform vec4 uWind,uProp;
in vec3 position; in vec4 normal; in vec2 uv; in vec4 aux; in vec4 iA,iB; out vec3 vP,vN; out vec2 vU; out vec4 vX; out float vGr;
vec3 rq(vec4 q,vec3 v){return v+2.*cross(q.xyz,cross(q.xyz,v)+q.w*v);}
void main(){float d=length(uCam-iA.xyz);float k=smoothstep(uCut,uCut*.82,d);vec3 p=position*iA.w*k;vec3 q=rq(iB,p)+iA.xyz;
#ifdef FERN
 float f=max(normal.w,0.);q+=vec3(sin(uTime*2.7+iA.x*3.+position.x*4.),sin(uTime*3.3+iA.z*2.)*.6,cos(uTime*2.9+iA.z*3.))*.022*f*uWind.z;
 vec3 e=q-uProp.xyz;float w=uProp.w*exp(-dot(e.xz,e.xz)*.45)*f;q+=vec3(e.x,-.35,e.z)*w*.16;
#endif
 vP=q;vN=rq(iB,normal.xyz);vU=uv;vX=vec4(aux.xy,fract(iA.x*.37+iA.z*.71),position.y);vGr=position.y;gl_Position=projectionMatrix*viewMatrix*vec4(q,1.);}`;
const OBJ_F = /* glsl */ `${COMMON}${TBN}
uniform sampler2DArray uOC,uON,uMC,uMN; uniform sampler2D uFC; in vec3 vP,vN; in vec2 vU; in vec4 vX; in float vGr;
void main(){float nz=ign(gl_FragCoord.xy);vec3 V=normalize(uCam-vP),N=normalize(vN);
#ifdef FERN
 vec4 t=texture(uFC,vU);if(t.a<.3)discard;if(dot(N,V)<0.)N=-N;N=normalize(N*.5+vec3(0.,.7,0.));vec3 a=toLin(t.rgb)*mix(vec3(.5,.62,.42),vec3(.72,.76,.48),vX.z)*mix(.6,1.,smoothstep(0.,.25,vX.w));
 o=vec4(leaf(a,N,V,.55+ .45*smoothstep(0.,.3,vX.w),shadowAt(vP,N,nz,6),.75),1.);
#else
 float L=floor(vX.y*255.+.5);vec3 a=toLin(texture(uOC,vec3(vU,L)).rgb),m=texture(uON,vec3(vU,L)).xyz*2.-1.;
 vec3 Nn=normalize(cotan(N,vP,vU)*(m*vec3(1.25,1.25,1.)));float r=.9,ao=1.;
 if(L<6.&&L>3.){vec3 w=abs(N);vec2 q=w.y>.6?vP.xz:(w.x>w.z?vP.zy:vP.xy);vec3 dt=texture(uMC,vec3(q*.75,5.)).rgb,dn=texture(uMN,vec3(q*.75,5.)).rgb;
  a*=mix(vec3(1.),toLin(dt)*4.,.45);Nn=normalize(Nn+vec3(dn.x-.5,0.,.5-dn.y)*.5);
  a*=vec3(.72,.73,.72);
  float mossN=texture(uNoise,vP.xz*.23).r*.55+texture(uNoise,vP.xz*.9).b*.45;
  float ms=smoothstep(.38,.78,Nn.y+(mossN-.5)*.6)*step(.15,vX.w);
  a=mix(a,vec3(.055,.085,.026)*(0.6+0.8*dt.r),ms*.88);
  // Contact darkening at base (damp moss & soil hugging the stone)
  ao=.42+.58*smoothstep(-.25,.45,vX.w);
  r=mix(.92,.96,ms);
 }
 if(L>8.5&&L<9.5)r=.62;
 if(L>11.5&&L<12.5){ // concrete barrier grime
  a*=.85; float g=smoothstep(0.,.4,1.-sat(vX.w)); a*=1.-.25*g;
 }
 o=vec4(shade(a,Nn,V,r,ao,shadowAt(vP,N,nz,6),irr(Nn)),1.);
#endif
}`;

/* ------------------------------------------------------------------ grass */
const GRASS_V = /* glsl */ `#define VERT 1
${COMMON}${VS}
uniform float uGR; uniform vec4 uPU[7]; uniform vec2 uPS[7]; uniform vec4 uProp;
in vec3 position; in vec3 aD; in vec4 iA,iB; out vec2 vU; out vec3 vP; out vec4 vC; out vec3 vT; out vec2 vCard;
void main(){
 int ty=int(iB.y+.5); vec3 b=(modelMatrix*vec4(iA.xyz,1.)).xyz;
 float d=length(uCam-b); float k=smoothstep(uGR, uGR*.62, d+iB.w*uGR*.2);
 float s=iA.w*(.25+.75*k);
 vec2 sz=uPS[ty]*s;
 float a=iB.x+aD.x; vec3 t=vec3(cos(a),0.,sin(a));
 float y=position.y;
 // Three crossed cards share exact root centre b; arch tips slightly outward
 vec3 p = b + t*(position.x*sz.x*.5) + vec3(0., y*sz.y*.96, 0.) + t*(y*y*sz.x*.06);
 float g=sin(uTime*1.7+dot(b.xz,vec2(.21,.17)))*.5+.5;
 p.xz += uWind.xy*uWind.z*y*y*sz.y*(.09+.16*g);
 // Propwash bend from drone rotors
 vec3 e=p-uProp.xyz; float r2=dot(e.xz,e.xz); float w=uProp.w*exp(-r2*.4)*y;
 p.xz+=normalize(e.xz+vec2(1e-4))*w*.22; p.y-=w*.16*sz.y;
 vP=p;
 vec4 q=uPU[ty];
 vU=vec2(q.x+q.z*(position.x*.5+.5), q.y+q.w*(1.-y));
 vC=vec4(0., iB.z, y, float(ty));
 vT=vec3(-t.z, 0., t.x); vCard=vec2(position.x*.5+.5, y);
 gl_Position=k<=0.01?vec4(2.,2.,2.,1.):projectionMatrix*viewMatrix*vec4(p,1.);
}`;
const GRASS_F = /* glsl */ `${COMMON}
uniform sampler2D uPC; uniform sampler2DArray uMC; in vec2 vU; in vec3 vP; in vec4 vC; in vec3 vT; in vec2 vCard;
void main(){
 vec4 t=texture(uPC,vU);
 float dx=abs(vCard.x*2.-1.);
 // Fan envelope: blades emerge from one narrow root bundle (width .16) and flare outward with height
 float halfW=mix(.03,.72,pow(smoothstep(0.,.85,vCard.y),.75));
 float fan=smoothstep(halfW, halfW*.45, dx);
 float alpha=t.a*fan*smoothstep(.0,.11,vCard.y);
 if(alpha<.32) discard;
 float h=vCard.y;
 vec3 V=normalize(uCam-vP);
 // Outward fan normal (radial from tuft centre + up) -> real 3D cushion shading, not flat curtain
 vec3 sideDir=normalize(cross(vT, vec3(0.,1.,0.)));
 vec3 N=normalize(vec3(0.,.78,0.) + vT*(vCard.x*2.-1.)*.6 + sideDir*.22);
  vec4 n1=texture(uNoise, vP.xz/85.);
  vec3 ground=toLin(texture(uMC, vec3(vP.xz*.55, 2.)).rgb)*vec3(.46,.58,.28);
  // Dead straw and sun-bleached tufts break up the uniform green carpet (per-tuft random vC.y)
  vec3 blade=toLin(t.rgb)*mix(vec3(1.08,1.12,.97),vec3(1.2,1.0,.6),smoothstep(.6,.95,vC.y));
  vec3 a=mix(ground, blade, .78)*mix(vec3(.9,.95,.8), vec3(1.02,.99,.84), sat(n1.b*.6+vC.y*.3-.12));
  float rootAO=mix(.68, 1.0, smoothstep(0.,.8,h));
  float sh=shadowAt(vP, vec3(0.,1.,0.), ign(gl_FragCoord.xy)*.3, 4);
  o=vec4(leaf(a,N,V,rootAO,sh,.72*h),1.);
}`;

/* ------------------------------------------------------------- structures */
const STR_V = /* glsl */ `${VS} in vec3 position; in vec4 normal; in vec4 aux;
#ifdef INST
in vec4 iA,iB;
#endif
out vec3 vP,vN,vO,vG; out vec4 vX;
void main(){vec3 p=position,n=normal.xyz;
#ifdef INST
 float c=cos(iB.x),s=sin(iB.x);vec3 w=vec3(c*p.x+s*p.z,p.y,-s*p.x+c*p.z)*iA.w+iA.xyz;vN=vec3(c*n.x+s*n.z,n.y,-s*n.x+c*n.z);
#else
 vec3 w=(modelMatrix*vec4(p,1.)).xyz;vN=mat3(modelMatrix)*n;
#endif
 vP=w;vO=p;vG=normal.xyz;vX=aux;
 gl_Position=projectionMatrix*viewMatrix*vec4(w,1.);}`;
const STR_F = /* glsl */ `${COMMON}${TBN} uniform sampler2DArray uMC,uMN,uOC,uON; ${ROAD}
in vec3 vP,vN,vO,vG; in vec4 vX;
void main(){
 float nz=ign(gl_FragCoord.xy),L=floor(vX.y*255.+.5);
 vec3 V=uCam-vP;float dist=length(V);V/=dist;vec3 N=normalize(vN);
 vec3 g=abs(N),a;vec3 Nn=N;float r=.88;
 // Triplanar selection by geometric normal (in world space for non-instanced buildings so bricks align globally)
 vec3 Tw,Bw;vec2 q;
 if(g.y>.62){q=vP.xz;Tw=vec3(1.,0.,0.);Bw=vec3(0.,0.,1.);}
 else if(g.x>g.z){q=vec2(vP.z,-vP.y);Tw=vec3(0.,0.,1.);Bw=vec3(0.,-1.,0.);}
 else{q=vec2(vP.x,-vP.y);Tw=vec3(1.,0.,0.);Bw=vec3(0.,-1.,0.);}
 vec4 w1=texture(uNoise,q/13.),w2=texture(uNoise,q/53.+.3),w3=texture(uNoise,q/3.7);
 float up=smoothstep(.55,.92,N.y);
 float ao = mix(.14, 1.0, pow(clamp(vX.x,0.,1.), .85));
 if(L>19.5&&L<29.5){ // steel (crane lattice / poles fittings)
   float ru=smoothstep(.38,.68,w1.r*.5+w3.g*.5);
   a=mix(vec3(.085,.088,.09),vec3(.11,.045,.02),ru);
   r=mix(.42,.78,ru);
   float sh=shadowAt(vP,N,nz,6);
   o=vec4(shade(a,N,V,r,ao,sh,irr(N)),1.);return;
 }
 if(L<8.){ // bridge asphalt deck (aux.z = 0..1 across 10.2 m width)
   float rd=(vX.z*2.-1.)*5.1; a=vec3(0.); vec3 nn=vec3(0.,0.,1.); float rk=.85;
   vec2 auv=vec2(rd, vP.z);
   roadSurf(rd, vP.z, dFdx(auv), dFdy(auv), dist, a, nn, rk, 1.);
   float sh=shadowAt(vP,N,nz,8);
   o=vec4(shade(a, normalize(vec3(nn.x,1.,nn.y)), V, rk, ao, sh, irr(vec3(0.,1.,0.))), 1.);
   return;
 }
 // ---- Railway materials: rails, ballast, sleepers, wagons, bridge steel ----
 if(L==48.||L==49.||(L>=56.&&L<=66.)){
   vec3 LN=normalize(vG), LP=vO;
   float ax=abs(LN.x), ay=abs(LN.y), az=abs(LN.z);
   vec2 lq; if(ay>.6) lq=vec2(LP.x, LP.z); else if(az>=ax) lq=vec2(LP.x, LP.y); else lq=vec2(LP.z, LP.y);
   float shL=shadowAt(vP,N,nz,6), rL=.85, aoL=ao;
   vec3 E=irr(N);
   if(L>55.5&&L<56.5){ // 56 RAIL: shiny steel rail head on top, rusty sides
     if(N.y>.72){ a=vec3(.30,.31,.32); rL=.28; E=irr(vec3(0.,1.,0.)); }
     else { a=vec3(.11,.048,.026)*(.75+.5*w3.r); rL=.8; }
   } else if(L>56.5&&L<57.5){ // 57 BALLAST crushed stone (layer 6)
     vec2 uv=lq*vec2(.65,.65); vec3 m=texture(uMN,vec3(uv,6.)).xyz;
     a=toLin(texture(uMC,vec3(uv,6.)).rgb)*vec3(1.2,1.2,1.18); rL=.94;
     N=normalize(cotan(N,vP,uv)*vec3((m.x*2.-1.)*1.4,(m.y*2.-1.)*1.4,1.));
   } else if(L>57.5&&L<58.5){ // 58 SLEEPER creosote timber sleepers
     vec2 uv=vec2(lq.x*1.2, lq.y*1.1); float l=lum(toLin(texture(uMC,vec3(uv,16.)).rgb));
     a = N.y>.72 ? vec3(l*1.45,l*1.38,l*1.22) : vec3(l*0.62, l*0.5, l*0.42); rL=.9;
   } else if(L>48.0&&L<49.5){ // 49 bordeaux passenger coach livery
     float rust=smoothstep(.42,.78,w1.r*.55+w3.g*.45);
     a=mix(vec3(.18,.045,.036),vec3(.14,.055,.03),rust*.6); rL=mix(.62,.88,rust);
   } else if(L==48.){ // 48 classic Soviet dark-green platzkart with rust & peeling
     float rust=smoothstep(.46,.78,w1.r*.5+w3.b*.5), streak=texture(uNoise,vec2(lq.x*2.2,lq.y*.15)).g;
     a=mix(vec3(.048,.11,.062),vec3(.17,.065,.03),rust*.7)*(.88+.25*streak); rL=mix(.48,.82,rust);
   } else if(L>59.5&&L<60.5){ // 60 rusty iron dark (gondolas, couplers, bogies, rusted metal)
     float rust=smoothstep(.28,.66,w1.g*.5+w3.r*.5);
     a=mix(vec3(.055,.06,.062),vec3(.13,.05,.022),rust); rL=mix(.5,.9,rust);
   } else if(L>58.5&&L<59.5){ // 59 boxcar oxide-red with rust & panel streaks
     float rust=smoothstep(.38,.75,w1.r*.55+w3.g*.45);
     a=mix(vec3(.24,.065,.034),vec3(.17,.06,.028),rust*.75)*(.85+.3*texture(uNoise,vec2(lq.x*3.,lq.y*.3)).r); rL=mix(.72,.88,rust);
   } else if(L>60.5&&L<61.5){ // 61 coach interior cream/olive panels
     a=vec3(.28,.27,.19)*(.85+.25*w3.g); rL=.78;
   } else if(L>61.5&&L<62.5){ // 62 blue platzkart livery
     float rust=smoothstep(.45,.78,w1.b*.55+w3.r*.45);
     a=mix(vec3(.065,.12,.2),vec3(.16,.06,.03),rust*.7); rL=mix(.5,.85,rust);
   } else if(L>62.5&&L<63.5){ // 63 bridge steel girder riveted look
     float riv=pow(max(0.,sin(lq.x*14.)*sin(lq.y*14.)),10.);
     a=vec3(.085,.05,.032)*(.85+.4*w1.r)+vec3(riv*.04); rL=.78;
   } else if(L>63.5&&L<64.5){ a=vec3(.42,.32,.07)*(.7+.5*w3.r); rL=.88; } // 64 faded yellow safety line
   else if(L>64.5){ a=vec3(.3,.28,.21)*(.85+.25*w1.b); rL=.8; } // 65 cream oil paint walls
   o=vec4(shade(a,N,V,rL,aoL,shL,E),1.); return;
 }
 // ---- New World Expansion materials: wooden houses, interiors, roofs, rustic props ----
 if(L==8.){ // garden soil beds (layer 8 mud texture)
   vec2 uv=vP.xz*.42;
   vec3 m=texture(uMN,vec3(uv,8.)).rgb;
   a=toLin(texture(uMC,vec3(uv,8.)).rgb)*vec3(.85,.8,.74);
   o=vec4(shade(a,N,V,.95,ao*.85,shadowAt(vP,N,nz,5),irr(N)),1.); return;
 }
 if(L>=29.5){
   vec3 LN=normalize(vG), LP=vO;
   float ax=abs(LN.x), ay=abs(LN.y), az=abs(LN.z);
   vec2 lq; bool wallZ = az>=ax;
   if(ay>.6) lq=vec2(LP.x, LP.z); else if(wallZ) lq=vec2(LP.x, LP.y); else lq=vec2(LP.z, LP.y);
   float shL=shadowAt(vP,N,nz,6);
   float rL=.88; vec3 Nn=N; vec3 col=vec3(0.);
   if(L<31.5){ // M_LOG 30 exterior logs & M_LOG_IN 31 warm interior logs
     bool inner=L>30.5;
     vec2 uv=vec2(lq.x*0.15, LP.y*0.42);
     vec3 c=toLin(texture(uMC,vec3(uv,16.)).rgb), m=texture(uMN,vec3(uv,16.)).xyz;
     float l=lum(c);
     a=inner? vec3(l*1.85,l*1.2,l*0.68) : vec3(l*1.12, l*1.06, l*0.98);
      float rowY=fract(LP.y/0.235); a*=0.72+0.28*smoothstep(0.,.22,rowY)*smoothstep(0.,.2,1.-rowY);
      a*=.9+.17*fract(sin(floor(LP.y/0.235)*12.9898)*43758.5453); // per-log course variation
     Nn=normalize(cotan(N,vP,uv)*vec3((m.x*2.-1.)*0.35,(m.y*2.-1.)*0.45,1.));
     rL=.88;
   } else if(L<32.5){ // M_PLANK weathered grey-brown boards
     vec2 uv=lq*vec2(.22,.85); a=toLin(texture(uMC,vec3(uv,16.)).rgb); float l=lum(a); a=mix(a,vec3(l*1.2),.65)*vec3(1.18,1.12,1.05);
     vec3 m=texture(uMN,vec3(uv,16.)).xyz; Nn=normalize(cotan(N,vP,uv)*vec3((m.x*2.-1.)*1.1,(m.y*2.-1.)*1.1,1.));
   } else if(L<33.5){ // M_SIDING dark weathered siding boards
     vec2 uv=lq*vec2(.45,.45); a=toLin(texture(uMC,vec3(uv,17.)).rgb); float l=lum(a); a=mix(a,vec3(l*2.6),.35);
     vec3 m=texture(uMN,vec3(uv,17.)).xyz; Nn=normalize(cotan(N,vP,uv)*vec3((m.x*2.-1.),(m.y*2.-1.),1.)); rL=.88;
   } else { a=vec3(.06); }
   if(L>=33. && L<35.5){ // 34 blue paint boards (g18) & 35 green paint boards (g20)
     vec2 uv=lq*vec2(.45,.45);
     if(L>33.5) { // M_PAINT_GREEN 35 uses layer 20
       uv=lq*vec2(.42,.45); a=toLin(texture(uMC,vec3(uv,20.)).rgb)*1.25;
       vec3 m=texture(uMN,vec3(uv,20.)).xyz; Nn=normalize(cotan(N,vP,uv)*vec3((m.x*2.-1.)*1.1,(m.y*2.-1.)*1.1,1.));
     } else { // M_PAINT_BLUE 34 uses layer 18
       uv=lq*vec2(.42,.45); a=toLin(texture(uMC,vec3(uv,18.)).rgb)*1.15;
       vec3 m=texture(uMN,vec3(uv,18.)).xyz; Nn=normalize(cotan(N,vP,uv)*vec3((m.x*2.-1.)*1.1,(m.y*2.-1.)*1.1,1.));
     }
     rL=.84;
   }
   if(L>35.5&&L<36.5){ vec2 uv=lq*vec2(.4,.44); a=toLin(texture(uMC,vec3(uv,16.)).rgb)*vec3(2.2,1.55,0.78); rL=.88; }
   if(L>36.5&&L<37.5){ // M_TRIM carved white/cream wood
     vec2 uv=lq*vec2(.5,.6); vec3 c=toLin(texture(uMC,vec3(uv,16.)).rgb); float l=lum(c);
     a=vec3(l)*vec3(3.4,3.3,3.0); a=mix(a,c*vec3(.8,.75,.68),smoothstep(.5,.78,w1.g)*.55); rL=.85;
   }
   if(L>37.5&&L<39.5){ // Wallpapers 38 & 39 with peeling corners
     vec2 uv=lq*vec2(.8,.6); float lp=lum(toLin(texture(uMC,vec3(uv,10.)).rgb));
     float stripe=sin(lq.x*16.)*.5+.5, motif=pow(max(0.,sin(lq.x*32.)*sin(lq.y*30.)),3.);
     vec3 wp = L<38.5 ? mix(vec3(.24,.16,.10),vec3(.32,.22,.13),stripe*.35+motif*.65) : mix(vec3(.15,.22,.17),vec3(.21,.28,.22),stripe*.35+motif*.65);
     wp*=.9+.18*lp;
     float peel=smoothstep(.68,.88,w1.r*.55+w3.g*.45);
     a=mix(wp,vec3(0.23,0.21,0.18)*(0.8+0.5*lp),peel*.85); rL=.94;
   }
   if(L>39.5&&L<40.5){ // Soviet green oil paint
     float l=lum(toLin(texture(uMC,vec3(lq*.6,12.)).rgb));
     a=vec3(.075,.12,.072)*(.75+.5*l*2.); a=mix(a,vec3(.19,.2,.15),smoothstep(.72,.92,w3.g)*.4); rL=.72;
   }
   if(L>40.5&&L<43.5){ // Roofs: 41 grey asbestos slate, 42 rusty corrugated iron
     vec2 uv=vec2(lq.x*1.05, lq.y*.55);
     vec3 m=texture(uMN,vec3(uv,15.)).xyz; Nn=normalize(cotan(N,vP,uv)*vec3((m.x*2.-1.)*1.6,(m.y*2.-1.)*1.6,1.));
     if(L<41.5){ float l=lum(toLin(texture(uMC,vec3(uv,15.)).rgb)); a=vec3(l)*vec3(1.55,1.6,1.65); rL=.9; }
     else { float l=lum(toLin(texture(uMC,vec3(uv,15.)).rgb)); float rr=smoothstep(.3,.7,w1.r*.6+w3.r*.4); a=mix(vec3(.17,.055,.026),vec3(l)*vec3(1.2,1.15,1.05),rr*.5); rL=mix(.86,.74,rr); }
     // Moss on roof planes up-facing
     if(up>.1){ float ms=smoothstep(.48,.75,w1.g*.5+w2.r*.5)*up; a=mix(a,a*vec3(.65,.85,.4),ms*.7); }
   }
   if(L>42.5&&L<43.5){ // M_WOOD_FLOOR plank floorboards
     vec2 uv=lq*vec2(.45,.45); vec3 c=toLin(texture(uMC,vec3(uv,19.)).rgb); float l=lum(c);
     a=mix(c,vec3(l*.42),0.72)*vec3(1.5,1.25,0.95);
     vec3 m=texture(uMN,vec3(uv,19.)).xyz; Nn=normalize(cotan(N,vP,uv)*vec3((m.x*2.-1.),(m.y*2.-1.),1.)); rL=.8;
   }
   if(L>43.5&&L<44.5){ // M_DARK_WOOD creosote dark timber
     a=toLin(texture(uMC,vec3(lq*.5,16.)).rgb)*vec3(.42,.38,.35); rL=.88;
   }
   if(L>44.5&&L<45.5){ // M_FABRIC faded stripes / ticking mattress
     float st=sin(lq.x*55.)*.5+.5;
     a=mix(vec3(.19,.08,.06),vec3(.11,.14,.19),smoothstep(.35,.65,st))*(.65+.5*w1.g); rL=.96;
   }
   if(L>45.5&&L<46.5){ // M_STOVE whitewashed Russian brick stove with soot
     float l=lum(toLin(texture(uMC,vec3(lq*.7,12.)).rgb));
     a=vec3(.4,.38,.33)*(.7+.6*l); a=mix(a,vec3(.035,.03,.028),smoothstep(.58,.78,w1.b*.6+w3.r*.4)*.85); rL=.9;
   }
   if(L>51.5&&L<53.5){ // 52 blue car, 53 cream car rusty
     vec3 base = L<52.5 ? vec3(.13,.23,.27) : vec3(.27,.23,.16);
     float rust=smoothstep(.3,.68,w1.r*.55+w3.g*.45);
     a=mix(base*(.7+.5*w1.b),vec3(.12,.038,.016),rust*.85); rL=mix(.42,.88,rust);
   }
   if(L>53.5&&L<54.5){ // 54 M_RUST_IRON rusty & peeling blue metal
     float rust=smoothstep(.28,.62,w1.g*.55+w3.r*.45);
     a=mix(vec3(.065,.1,.14),vec3(.15,.05,.02),rust)*(.75+.5*w1.r); rL=mix(.45,.88,rust);
   }
   if(L>54.5&&L<55.5){ // 55 M_PORCELAIN old enamelware
     a=vec3(.36,.35,.32)*(.7+.5*w3.b); rL=.38;
   }
    // Patchy sun-greying & damp variation across boards/logs (kills flat CG uniformity)
    a *= .86+.24*w2.g;
    a = mix(a, a*vec3(.94,.97,1.03), .3);
    vec3 E=irr(Nn);
    o=vec4(shade(a,Nn,V,rL,ao,shL,E),1.); return;
  }
  float s=1./3.0;
 vec3 tint=vec3(1.);
  if(L<9.5){s=1./3.4;tint=vec3(.8,.8,.78);} // dirty concrete
  else if(L<10.5){s=1./3.2;tint=vec3(.79,.78,.76);} // wall concrete 006
  else if(L<11.5){s=1./3.8;tint=vec3(.76,.77,.76);} // board concrete
  else if(L<12.5){s=1./3.1;tint=vec3(.97,.94,.89);} // worn plaster
  else if(L<13.5){s=1./2.2;tint=vec3(1.12,1.05,.97);} // brick
 else if(L<14.5){s=1./4.2;tint=vec3(1.05,1.04,1.0);} // floor
 else{s=1./2.6;tint=vec3(.62,.63,.62);r=.48;} // corrugated iron
 vec2 uv=q*s;
 vec3 m=texture(uMN,vec3(uv,L)).rgb; m.xy=m.xy*2.-1.;
 vec3 c0=toLin(texture(uMC,vec3(uv,L)).rgb);
 // Fine detail normal without ghosting albedo scales
 vec3 md=texture(uMN,vec3(uv*3.13, L==13.?13.:9.)).rgb; md.xy=md.xy*2.-1.;
 float det=1.-smoothstep(5.,26.,dist);
 a=c0*tint;
 Nn=normalize(cotan(N,vP,uv)*vec3(m.x*1.05,m.y*1.05,1.) + normalize(Tw)*md.x*.28*det + normalize(Bw)*md.y*.28*det);
 if(L>14.5) Nn=normalize(cotan(N,vP,uv)*vec3(m.x*.9,m.y*.9,1.));
  // Brick mortar contrast and slightly cooler mortar tint
  if(L>12.5&&L<13.5){float lum0=dot(a,vec3(.333));a=mix(a,vec3(lum0*.95),smoothstep(.42,.3,lum0)*.45);}
  // Subtle weathering (never harsh muddy smears)
  float st=texture(uNoise,vec2(q.x*.16,q.y*.018)).r*.6+w1.r*.4;
  a*=mix(1.,mix(.78,1.08,st),(1.-up)*.5);
  a*=mix(vec3(1.),mix(vec3(.82,.83,.82),vec3(1.07),smoothstep(.25,.75,w2.r)),.6);
  // Rain streaks running down walls + rust bleed on corrugated iron
  float streak=smoothstep(.55,.9,texture(uNoise,vec2(q.x*.5,q.y*.03)).g);
  a*=1.-.2*streak*(1.-up);
  if(L>14.5){float rust=smoothstep(.58,.85,w1.g*.6+w3.r*.4);a=mix(a,vec3(.15,.055,.022),rust*.55);r=mix(r,.85,rust);}
  // Dirt splash & moss at ground line (grounds the walls into the soil)
  float lo=(1.-smoothstep(0.,1.7,vO.y+w1.r*.9-.2))*(1.-up);
  a=mix(a,a*vec3(.45,.4,.3),lo*.3);
  a=mix(a,a*vec3(.62,.74,.42),lo*.34);
 if(up>.01){
  float ms=smoothstep(.6,.8,w1.r*.45+w2.b*.45+ao*.1)*up*smoothstep(.3,.8,ao)*.55;
  if(ms>.01){vec3 mc=toLin(texture(uMC,vec3(q*.34,2.)).rgb);a=mix(a,mc*vec3(.75,1.,.5),ms*.85);Nn=normalize(mix(Nn,N,.4));}
  // Damp satin wetness on horizontal concrete (not mirror-glass sheets)
  float pd=smoothstep(.6,.74,w2.g*.55+w1.b*.45)*up*uWet*(1.-ms);
  r=mix(r,mix(.86,.12,pd),up*uWet);a*=1.-.3*pd;
 }
 float sh=shadowAt(vP,N,nz,8);
  // Interior ambient: sky enters from above on floors/walls, warm floor bounce lights ceilings & lower walls
  vec3 skyPart = uSkyAmb*(.3 + .55*max(N.y,0.)) + uSunAmb*max(dot(N,uSunDir),.0);
  vec3 flBounce = uBounce*(2.1 + 1.3*(1.-max(N.y,0.)));
  vec3 E = mix(uBounce*.9, skyPart, clamp(N.y*.5+.5,0.,1.)) + flBounce*.6;
 float shA = shadowAt(vP,N,nz,8);
 vec3 col=shade(a,Nn,V,r,ao,sh,E);
 o=vec4(col,1.);
}`;

/* -------------------------------------------------------------------- sky */
const SKY_V = /* glsl */ `precision highp float; in vec3 position; out vec2 vS; void main(){vS=position.xy;gl_Position=vec4(position.xy,.9999999,1.);}`;
const SKY_F = /* glsl */ `${COMMON} uniform vec3 uRx,uUy,uFw; uniform vec4 uDisc; in vec2 vS;
void main(){vec3 d=normalize(uFw+uRx*vS.x+uUy*vS.y);vec3 c=skyTex(d,0.);
 float mu=dot(d,uSunDir);float a=acos(clamp(mu,-1.,1.));c+=uDisc.rgb*(smoothstep(.02,.004,a)*uDisc.a*.35+pow(max(mu,0.),380.)*uDisc.a*.05);
 gbuf(vec3(0.,1.,0.),1.,0.,0.);o=vec4(c,1.);}`;

/* ------------------------------------------------------------------ wires */
const WIRE_V = /* glsl */ `${VS} precision highp float; uniform vec3 uCam;uniform float uTime;uniform vec4 uWind; in vec3 position,aT; in vec2 aS; out vec3 vP,vN; out float vK;
void main(){vec3 p=(modelMatrix*vec4(position,1.)).xyz;p.xz+=uWind.xy*sin(uTime*.9+aS.y)*.12*uWind.z*sin(aS.y*3.1416);vec3 v=uCam-p;float d=length(v);v/=d;vec3 s=normalize(cross(aT,v));float w=max(.017,d*.00085);vK=.017/w;p+=s*aS.x*w;vP=p;vN=normalize(v+s*aS.x);gl_Position=projectionMatrix*viewMatrix*vec4(p,1.);}`;
const WIRE_F = /* glsl */ `${COMMON} in vec3 vP,vN; in float vK; void main(){if(ign(gl_FragCoord.xy)>vK*1.6)discard;o=vec4(shade(vec3(.035),normalize(vN),normalize(uCam-vP),.38,.8,1.,irr(vec3(0.,.4,0.))),1.);}`;

/* ------------------------------------------------------------- depth only */
const DEP_V = /* glsl */ `${VS} in vec3 position;
#ifdef INST
in vec4 iA,iB;vec3 rq(vec4 q,vec3 v){return v+2.*cross(q.xyz,cross(q.xyz,v)+q.w*v);}
#endif
void main(){
#ifdef INST
 vec4 w=vec4(rq(iB,position*iA.w)+iA.xyz,1.);
#else
 vec4 w=modelMatrix*vec4(position,1.);
#endif
 gl_Position=projectionMatrix*viewMatrix*w;}`;
const DEP_F = /* glsl */ `precision highp float; out vec4 o; void main(){o=vec4(gl_FragCoord.z);}`;

export type Uniforms = Record<string, THREE.IUniform>;
export function makeMaterials(U: Uniforms) {
  const mk = (v: string, f: string, u: Uniforms = {}, o: Partial<THREE.ShaderMaterialParameters> = {}) =>
    new THREE.RawShaderMaterial({ glslVersion: THREE.GLSL3, vertexShader: v, fragmentShader: f, uniforms: { ...U, ...u }, ...o, defines: { GBUF: 1, ...(o.defines || {}) } });
  const dep = { side: THREE.DoubleSide, polygonOffset: true, polygonOffsetFactor: 1.5, polygonOffsetUnits: 2 } as const;
  return {
    terrain: mk(TERRAIN_V, TERRAIN_F),
    imp: mk(IMP_V(false), IMP_F, {}, { side: THREE.DoubleSide }),
    impSh: mk(IMP_V(true), IMP_SH, {}, { side: THREE.DoubleSide }),
    tree: (H: number, cy: number) => mk(TREE_V, TREE_F, { uH: { value: H }, uCy: { value: cy } }, { side: THREE.DoubleSide }),
    obj: (cut: number) => mk(OBJ_V, OBJ_F, { uCut: { value: cut } }),
    fern: (cut: number) => mk(OBJ_V, OBJ_F, { uCut: { value: cut } }, { side: THREE.DoubleSide, defines: { FERN: 1 } }),
    grass: mk(GRASS_V, GRASS_F, {}, { side: THREE.DoubleSide }),
    struct: mk(STR_V, STR_F),
    structI: mk(STR_V, STR_F, {}, { defines: { INST: 1 } }),
    sky: mk(SKY_V, SKY_F, {}, { depthWrite: false, depthFunc: THREE.LessEqualDepth }),
    wire: mk(WIRE_V, WIRE_F, {}, { side: THREE.DoubleSide }),
    depth: mk(DEP_V, DEP_F, {}, dep),
    depthI: mk(DEP_V, DEP_F, {}, { ...dep, defines: { INST: 1 } }),
  };
}
export type Mats = ReturnType<typeof makeMaterials>;
