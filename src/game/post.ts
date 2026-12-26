/** Frame pipeline: shadows -> HDR scene -> GTAO-ish AO & shafts -> fog+water -> TAA -> motion blur -> bloom -> camera */
import * as THREE from "three";
import { COMMON, type Uniforms } from "./glsl";

const FSV = /* glsl */ `precision highp float; in vec3 position; out vec2 vUv; void main(){vUv=position.xy*.5+.5;gl_Position=vec4(position.xy,0.,1.);}`;
const HEAD = /* glsl */ `precision highp float; precision highp int; precision highp sampler2D; in vec2 vUv; out vec4 o;`;
const CAMFN = /* glsl */ `uniform vec3 uRx,uUy,uFw; uniform vec4 uPj;
float lz(float d){return 2.*uPj.z*uPj.w/(uPj.w+uPj.z-(d*2.-1.)*(uPj.w-uPj.z));}
vec3 ray(vec2 uv){vec2 n=uv*2.-1.;return uFw+uRx*n.x+uUy*n.y;}`;

/* ---------------- Half-resolution AO + volumetric light-shaft visibility ---------------- */
const AO_F = /* glsl */ `${COMMON} in vec2 vUv; ${CAMFN} uniform sampler2D tD,tG; uniform vec2 uFull,uHalf; uniform vec4 uFog; uniform vec3 uFwd;
vec3 vp(vec2 uv){float z=lz(textureLod(tD,uv,0.).r);return vec3((uv*2.-1.)*z/uPj.xy,-z);}
void main(){
  vec2 px=1./uFull;
  float d0=textureLod(tD,vUv,0.).r, z0=lz(d0);
  float nz=ign(gl_FragCoord.xy), ao=1.;
#ifdef GTAO
  // Ground-truth ambient occlusion (Jimenez 2016): horizon search in GT_D slices, cosine-weighted visibility, G-buffer normals
  if(d0<1. && z0<160.){
    vec3 p=vp(vUv);
    vec3 Nw=octD(texelFetch(tG,ivec2(gl_FragCoord.xy)*2+1,0).xy);
    vec3 n=vec3(dot(Nw,normalize(uRx)),dot(Nw,normalize(uUy)),-dot(Nw,uFwd));
    vec3 V=normalize(-p); if(dot(n,V)<0.) n=-n;
    float Rw=GT_R*(1.+z0*.02), rp=clamp(Rw*uPj.y*.5*uHalf.y/z0, 2., 96.);
    float nz2=ign(gl_FragCoord.yx+71.3), vis=0.;
    for(int di=0;di<GT_D;di++){
      float phi=(float(di)+nz)*PI/float(GT_D); vec2 om=vec2(cos(phi),sin(phi));
      vec3 dv=vec3(om,0.), od=dv-dot(dv,V)*V, ax=normalize(cross(od,V));
      vec3 pn=n-ax*dot(n,ax); float sg=sign(dot(od,pn)), pl=length(pn)+1e-5;
      float cn=sat(dot(pn,V)/pl), na=sg*acos(cn);
      float l0=cos(na+1.5708), l1=cos(na-1.5708), h0=l0, h1=l1;
      for(int st=0;st<GT_S;st++){
        float f=(float(st)+nz2*.7+.3)/float(GT_S); f=max(1.,f*f*rp);
        vec2 off=om*f/uHalf;
        vec3 s0=vp(clamp(vUv+off,vec2(0.),vec2(1.)))-p, s1=vp(clamp(vUv-off,vec2(0.),vec2(1.)))-p;
        float q0=dot(s0,s0), q1=dot(s1,s1);
        float c0=dot(s0,V)*inversesqrt(max(q0,1e-8)), c1=dot(s1,V)*inversesqrt(max(q1,1e-8));
        h0=max(h0,mix(l0,c0,sat(1.-q0/(Rw*Rw)))); h1=max(h1,mix(l1,c1,sat(1.-q1/(Rw*Rw))));
      }
      float a0=-acos(h1), a1=acos(h0);
      a0=na+clamp(a0-na,-1.5708,1.5708); a1=na+clamp(a1-na,-1.5708,1.5708);
      float sn=sin(na);
      vis+=pl*.25*((cn+2.*a0*sn-cos(2.*a0-na))+(cn+2.*a1*sn-cos(2.*a1-na)));
    }
    ao=sat(vis/float(GT_D));
    // multi-bounce approximation keeps creases from going black (mean albedo .35)
    ao=max(ao,((ao*.3817-2.3209)*ao+1.6546)*ao);
    ao=mix(ao,1.,smoothstep(110.,160.,z0));
  }
#else
  if(d0<1. && z0<135.){
    vec3 p=vp(vUv);
    vec3 dxa=vp(vUv+vec2(px.x*2.,0.))-p, dxb=p-vp(vUv-vec2(px.x*2.,0.));
    vec3 dya=vp(vUv+vec2(0.,px.y*2.))-p, dyb=p-vp(vUv-vec2(0.,px.y*2.));
    vec3 dx=abs(dxa.z)<abs(dxb.z)?dxa:dxb, dy=abs(dya.z)<abs(dyb.z)?dya:dyb;
    vec3 n=normalize(cross(dx,dy)); if(n.z<0.)n=-n;
    float R=mix(.65,2.8,sat(z0/45.));
    float sum=0.;
    for(int i=0;i<20;i++){
      if(i>=AO_N) break;
      float fi=(float(i)+nz)/float(AO_N);
      float a=float(i)*2.39996+nz*6.28318;
      float r=sqrt(fi)*R;
      vec2 duv=vec2(cos(a)*r*uPj.x/z0*.5, sin(a)*r*uPj.y/z0*.5);
      vec3 S=vp(vUv+duv);
      vec3 v=S-p; float dd=length(v);
      float w=max(0.,1.-(dd*dd)/(R*R));
      float c=max(0.,dot(n,v/max(dd,.0001))-.09);
      sum+=c*w;
    }
    ao=clamp(1.-2.65*sum/float(AO_N),0.,1.);
    ao=mix(ao,1.,smoothstep(80.,135.,z0));
  }
#endif
  // Volumetric shaft visibility: non-uniform steps out to ~520 m through height fog + wisp noise
  float sv=1.;
#ifdef VOL2
  // Sun in-scatter visibility weighted by scattering coefficient AND transmittance to the camera:
  // what the eye actually integrates along the ray. Shadowed air near the camera dims the glow, lit air behind it adds back.
  if(uShOn>.5){
    vec3 r=ray(vUv)/length(ray(vUv));
    float Lmax=min(z0,900.), T=1., acc=0., wsum=0., j=ign(gl_FragCoord.xy+37.);
    for(int i=0;i<64;i++){
      if(i>=SH_N) break;
      float t0=float(i)/float(SH_N), t1=float(i+1)/float(SH_N);
      float u0=1.5+(Lmax-1.5)*pow(t0,1.7), u1=1.5+(Lmax-1.5)*pow(t1,1.7), tt=mix(u0,u1,j), dl=u1-u0;
      vec3 wp=uCam+r*tt;
      float hFall=exp(-max(wp.y-uFog.w,-8.)/max(uFog.y,8.));
      float n=textureLod(uNoise, wp.xz/95.+vec2(0., wp.y*.002), 1.).r;
      float sig=uFog.x*uFogLoc*hFall*(.55+1.3*n)+uFog.z;
      float w=T*sig*dl; T*=exp(-sig*dl);
      acc+=w*shRaw(wp+vec3(0.,1.2,0.)); wsum+=w;
      if(T<.01) break;
    }
    sv=wsum>1e-6?acc/wsum:1.;
  }
#else
  if(uShOn>.5){
    vec3 r=ray(vUv)/length(ray(vUv));
    float Lmax=min(z0, 540.);
    float Lstart=min(z0, 2.);
    float acc=0., wsum=0., j=ign(gl_FragCoord.xy+37.);
        for(int i=0;i<24;i++){
      if(i>=SH_N) break;
      float t0=float(i)/float(SH_N), t1=float(i+1)/float(SH_N);
      // non-linear spacing (dense near camera, reaches far mist ahead)
      float u0=Lstart+(Lmax-Lstart)*(pow(t0,1.85)), u1=Lstart+(Lmax-Lstart)*(pow(t1,1.85));
      float tt=mix(u0,u1,j);
      vec3 wp=uCam+r*tt;
      float hFall=exp(-max(wp.y-uFog.w, -8.)/max(uFog.y,8.));
      float n=textureLod(uNoise, wp.xz/95.+vec2(0., wp.y*.002), 1.).r;
      float w=(u1-u0)*hFall*(.45+1.3*n)/(1.+tt*.012);
      float vis=shRaw(wp+vec3(0.,1.2,0.));
      acc+=w*vis; wsum+=w;
    }
    sv=wsum>1e-5?acc/wsum:1.;
  }
#endif
  o=vec4(ao,sv,min(z0,6e4),1.);
}`;

/* ---------------- Full-res composition: bilateral AO, water, heterogeneous fog ---------------- */
const COMP_F = /* glsl */ `${COMMON} in vec2 vUv; ${CAMFN}
uniform sampler2D tC,tD,tA,tW,tG,tH,tB0,tB1,tB2; uniform mat4 uVP,uPVP; uniform float uReset; uniform vec3 uFwd; uniform vec2 uHalf; uniform vec4 uFog; uniform vec3 uFogSun,uFogTint; uniform float uHG;
float tau(float y,float dy,float t,float D){float a=D*exp(-max(y-uFog.w,-8.)/uFog.y),k=clamp(dy*t/uFog.y,-30.,60.);return a*t*(abs(k)>1e-3?(1.-exp(-k))/k:1.-.5*k);}
float hg(float c,float g){float q=1.+g*g-2.*g*c;return (1.-g*g)/(4.*3.14159*q*sqrt(q));}
vec3 fogSky(vec3 d){vec3 h=normalize(vec3(d.x,max(d.y*.22,.03),d.z));vec3 s=skyTex(h,2.6);return s*.88*uFogTint + uSkyAmb*.08;}
vec4 ssr(vec3 p,vec3 r,float j){float st=.7,t=.25+j*st;for(int i=0;i<SSR_N;i++){vec4 c=uVP*vec4(p+r*t,1.);if(c.w<.1)break;vec2 u=c.xy/c.w*.5+.5;if(u.x<0.||u.y<0.||u.x>1.||u.y>1.)break;float dz=c.w-lz(textureLod(tD,u,0.).r);
  if(dz>0.&&dz<st*2.+.6){float a=t-st,b=t;for(int k=0;k<4;k++){float m=(a+b)*.5;c=uVP*vec4(p+r*m,1.);u=c.xy/c.w*.5+.5;if(c.w-lz(textureLod(tD,u,0.).r)>0.)b=m;else a=m;}vec2 e=smoothstep(vec2(0.),vec2(.08),u)*smoothstep(vec2(0.),vec2(.08),1.-u);return vec4(textureLod(tC,u,0.).rgb,e.x*e.y*b);}
  t+=st;st*=SSR_G;}return vec4(0.);}
#ifdef SSR2
// depth-buffer ray march for G-buffer surfaces: returns hit uv, distance, edge fade
vec4 ssr2(vec3 p,vec3 r,float j){float st=.3,t=.1+j*st;for(int i=0;i<SSR_N2;i++){vec4 c=uVP*vec4(p+r*t,1.);if(c.w<.1)break;vec2 u=c.xy/c.w*.5+.5;if(u.x<0.||u.y<0.||u.x>1.||u.y>1.)break;float dz=c.w-lz(textureLod(tD,u,0.).r);
  if(dz>0.&&dz<st*2.2+.35){float a=t-st,b=t;for(int k=0;k<5;k++){float m=(a+b)*.5;c=uVP*vec4(p+r*m,1.);u=c.xy/c.w*.5+.5;if(c.w-lz(textureLod(tD,u,0.).r)>0.)b=m;else a=m;}vec2 e=smoothstep(vec2(0.),vec2(.1),u)*smoothstep(vec2(0.),vec2(.1),1.-u);return vec4(u,b,e.x*e.y);}
  t+=st;st*=SSR_G2;}return vec4(0.);}
// previous frame's lit, fogged image (and its blurred mips) as the reflection source: glossy reflections for free
vec3 reflCol(vec2 u,float lod){vec3 a=textureLod(tH,u,0.).rgb,b=textureLod(tB0,u,0.).rgb,c=textureLod(tB1,u,0.).rgb,d=textureLod(tB2,u,0.).rgb;
  return lod<1.?mix(a,b,lod):(lod<2.?mix(b,c,lod-1.):mix(c,d,sat(lod-2.)));}
#endif
void main(){
  ivec2 ip=ivec2(gl_FragCoord.xy);
  float d=texelFetch(tD,ip,0).r; vec3 r=ray(vUv); float rl=length(r); vec3 dir=r/rl; float z=lz(d); bool sky=d>=1.; float dist=sky?1e5:z*rl;
  vec3 c=texelFetch(tC,ip,0).rgb;
  // Depth-aware 12-tap upsample of half-res AO & shafts (denoised, no cross-edge bleed)
  vec2 gp=vUv*uHalf-.5; vec2 fr=fract(gp); ivec2 b=ivec2(floor(gp)), mx=ivec2(uHalf)-1;
  float W=0.; vec2 as=vec2(0.);
  for(int j=-1;j<=2;j++) for(int i=-1;i<=2;i++){
    ivec2 q=clamp(b+ivec2(i,j),ivec2(0),mx);
    vec4 t=texelFetch(tA,q,0);
    float wx=(i==0?fr.x:(i==1?1.-fr.x:0.)); // outer ring handled below via gaussian
    float w=exp(-float(i*i+j*j)*.32) / (.05 + abs(t.z-min(z,6e4))/max(z*.04,1.));
    as+=t.xy*w; W+=w;
  }
  as/=max(W,1e-4);
  float ao=as.x, sv=as.y;
#ifdef GBUF
  // AO darkens only the indirect part of the light; direct sun keeps its shadow-map contact shadows
  vec4 G=texelFetch(tG,ip,0); float gr=floor(G.z/16.)/63., af=mod(G.z,16.)/15.; vec3 Nw=octD(G.xy);
#ifdef GTAO
  float occ=ao;
#else
  float occ=mix(ao*ao, ao, .35);
#endif
  if(!sky) c*=mix(1., occ, af);
#ifdef SSR2
  if(!sky && G.w*(1.-gr)>.012 && z<420.){
    vec3 P=uCam+dir*dist, R=normalize(reflect(dir,Nw));
    vec4 h=ssr2(P+Nw*.03+R*.02,R,ign(gl_FragCoord.xy+9.1));
    if(h.a>0.){
      vec3 Ph=P+R*h.z; vec4 hp=uPVP*vec4(Ph,1.); vec2 hu=hp.xy/hp.w*.5+.5; vec3 col;
      if(uReset<.5&&hp.w>0.&&hu.x>0.&&hu.y>0.&&hu.x<1.&&hu.y<1.) col=reflCol(hu,gr*gr*12.);
      else { float tt=exp(-tau(P.y,R.y,h.z,uFog.x)-uFog.z*h.z); col=textureLod(tC,h.xy,0.).rgb*tt+fogSky(R)*(1.-tt); }
      vec3 Rk=R; Rk.y=abs(Rk.y);
      // swap the sky reflection the surface shader already added for what is really mirrored there
      c+=G.w*(col-envR(normalize(Rk),gr))*h.a*(1.-smoothstep(300.,420.,z));
    }
  }
#endif
#else
  if(!sky){ float occ=mix(ao*ao, ao, .35); c*=mix(1., occ, mix(.88,.3,sat(lum(c)*2.5))); }
#endif

  // Water plane y=0
  if(dir.y<-.0005 && uCam.y>0.){
    float tw=uCam.y/-dir.y;
    if(tw<dist && tw<6000.){
      vec3 p=uCam+dir*tw;
      float lod=max(0.,log2(tw*.025));
      vec2 w1=textureLod(tW,p.xz/14.+uTime*vec2(.011,.007),lod).xy*2.-1., w2=textureLod(tW,p.zx/5.7-uTime*vec2(.021,.013),lod).xy*2.-1., w3=textureLod(tW,p.xz/63.+uTime*vec2(-.003,.004),max(0.,lod-1.)).xy*2.-1.;
      float am=mix(.45,1.3,textureLod(uNoise,p.xz/512.+uTime*.0015,2.).r)*uWind.z;
      vec2 wn=(w1*.045+w2*.032+w3*.035)*am/(1.+tw*.004); vec3 N=normalize(vec3(wn.x,1.,wn.y));
      float th=dist-tw;
      vec2 ru=vUv+wn*vec2(.25,.42)*sat(th*.4)*clamp(3./tw,.0,1.);
      float zr=lz(textureLod(tD,ru,0.).r); vec3 rr=ray(ru); float dr=zr*length(rr);
      vec3 bc=c;
      if(dr>tw){bc=textureLod(tC,ru,0.).rgb;th=dr-tw;}
      vec3 ab=exp(-th*vec3(.7,.52,.66));
      vec3 deep=irr(vec3(0.,1.,0.))*vec3(.018,.03,.022)+uSunCol*sv*vec3(.004,.008,.004);
      bc=bc*ab*.85+deep*(1.-ab);
      // wet shoreline: brighten the last few cm of depth (damp sand / shore film)
      float shore=smoothstep(.35,.02,th);
      bc=mix(bc,bc*vec3(1.12,1.1,1.04)+vec3(.012,.012,.01),shore*.5);
      vec3 R=reflect(dir,N); R.y=max(R.y,.004); R=normalize(R);
      float nv=sat(dot(-dir,N)), F=.02+.98*pow(1.-nv,5.);
      // chop breaks the mirror: roughen the sky reflection with fine noise
      vec3 rc=skyTex(R,2.+min(tw*.003,2.));
      float chop=textureLod(uNoise,p.xz*.55,1.).r;
      rc=mix(rc,skyTex(R,4.5),chop*.45);
      vec4 h=ssr(p+vec3(0.,.02,0.),R,nzHash(vUv));
      if(h.a>0.){float tt=exp(-tau(0.,R.y,h.a,uFog.x)-uFog.z*h.a); rc=mix(rc,h.rgb*tt+fogSky(R)*(1.-tt),sat(h.a*20.));}
      float sh=shRaw(p+vec3(0.,.1,0.)); vec3 H=normalize(uSunDir-dir); float nh=max(dot(N,H),0.);
      float ro=.0012+min(tw,600.)*.000006, dn=nh*nh*(ro-1.)+1.;
      rc+=uSunCol*min(ro/(PI*dn*dn)*.06,30.)*sh*max(uSunDir.y,.05);
      c=mix(bc,rc,F);
      c=mix(c,texelFetch(tC,ip,0).rgb,1.-smoothstep(0.,.08,dist-tw));
      dist=tw; sky=false;
    }
  }

  // Heterogeneous mist: height fog + fog banks pooled in low ground/valleys, modulated along ray
  float Dg=uFog.x*uFogLoc;
  float wisp=0., hPool=0.;
  for(int k=0;k<4;k++){
    float t=(float(k)+.5)*.25*min(dist,420.);
    vec3 wp=uCam+dir*t;
    float nz1=textureLod(uNoise,wp.xz/210.,1.).g, nz2=textureLod(uNoise,wp.xz/85.+vec2(uTime*.004),1.5).r;
    wisp+=smoothstep(.25,.8,nz1*.65+nz2*.5);
    hPool+=exp(-max(wp.y-uFog.w+3.,0.)/10.);
  }
  wisp*=.25; hPool*=.25;
  float fogAmt=(uFogLoc*.35+.65*smoothstep(22.,70.,dist)); // crisp air indoors, misty outdoors
  float th=(tau(uCam.y,dir.y,sky?3e4:dist,Dg)*(0.55+1.3*wisp) + tau(uCam.y,dir.y,sky?2e4:dist,Dg*.9)*hPool)*fogAmt;
  if(!sky) th+=uFog.z*dist*mix(1.,.55,sat((uCam.y+dir.y*min(dist,500.)*.5)/240.))*(uFogLoc*.2+.8);
  float T=exp(-th);
  float nearW=sat(1.-exp(-min(dist,80.)*.018))/max(1.-T,1e-4);
#ifdef VOL2
  float sL=clamp(sv,0.,1.); nearW=0.;
#else
  float sL=clamp(mix(1.,sv,nearW),0.,1.);
#endif
  vec3 fs=fogSky(dir);
  // Sun forward glow in mist (integrated phase normalised ~1/(4pi) so small numbers -> scale up)
  fs+=uFogSun*(hg(dot(dir,uSunDir),uHG)*15.0)*sL;
  // Subtle cool-blue shadow fog away from sun
  fs*=mix(vec3(.92,.96,1.04),vec3(1.08,1.04,.96),sat(dot(dir,uSunDir)*.5+.5));
  c=c*T+fs*(1.-T);
  o=vec4(min(c,vec3(500.)),min(z,6e4));
}`.replace("nzHash(vUv)", "ign(gl_FragCoord.xy+5.77)");

/* ---------------- Temporal AA ---------------- */
const TAA_F = /* glsl */ `${HEAD}${CAMFN} uniform sampler2D tC,tH; uniform mat4 uVPu,uPVP; uniform vec3 uCam; uniform vec2 uRes; uniform float uReset;
vec3 yc(vec3 c){return vec3(dot(c,vec3(.25,.5,.25)),dot(c,vec3(.5,0.,-.5)),dot(c,vec3(-.25,.5,-.25)));}
vec3 rg(vec3 c){float t=c.x-c.z;return vec3(t+c.y,c.x+c.z,t-c.y);}
vec3 tm(vec3 c){return c/(1.+max(c.r,max(c.g,c.b)));}vec3 itm(vec3 c){return c/max(1.-max(c.r,max(c.g,c.b)),.002);}
vec3 hist(vec2 uv){vec2 p=uv*uRes,c=floor(p-.5)+.5,f=p-c,w0=f*(-.5+f*(1.-.5*f)),w1=1.+f*f*(-2.5+1.5*f),w2=f*(.5+f*(2.-1.5*f)),w3=f*f*(-.5+.5*f),w12=w1+w2,q=c+w2/w12;
 vec2 a=(c-1.)/uRes,b=q/uRes,d=(c+2.)/uRes;vec4 s=vec4(textureLod(tH,vec2(b.x,a.y),0.).rgb,1.)*w12.x*w0.y+vec4(textureLod(tH,vec2(a.x,b.y),0.).rgb,1.)*w0.x*w12.y+vec4(textureLod(tH,b,0.).rgb,1.)*w12.x*w12.y+vec4(textureLod(tH,vec2(d.x,b.y),0.).rgb,1.)*w3.x*w12.y+vec4(textureLod(tH,vec2(b.x,d.y),0.).rgb,1.)*w12.x*w3.y;return max(s.rgb/s.a,vec3(0.));}
void main(){ivec2 ip=ivec2(gl_FragCoord.xy),mx=ivec2(uRes)-1;vec3 m1=vec3(0.),m2=m1,cc=m1;float z=1e9;ivec2 zp=ivec2(0);
 for(int y=-1;y<=1;y++)for(int x=-1;x<=1;x++){vec4 t=texelFetch(tC,clamp(ip+ivec2(x,y),ivec2(0),mx),0);vec3 c=yc(tm(t.rgb));m1+=c;m2+=c*c;if(x==0&&y==0)cc=c;if(t.a<z){z=t.a;zp=ivec2(x,y);}}
 m1/=9.;m2=sqrt(max(m2/9.-m1*m1,vec3(0.)));
 vec2 uz=vUv+vec2(zp)/uRes;vec3 P=uCam+ray(uz)*z;vec4 a=uVPu*vec4(P,1.),b=uPVP*vec4(P,1.);vec2 v=(b.xy/b.w-a.xy/a.w)*.5;vec2 hu=vUv+v;
 vec3 res=cc;if(uReset<.5&&b.w>0.&&hu.x>0.&&hu.y>0.&&hu.x<1.&&hu.y<1.){vec3 h=yc(tm(hist(hu)));vec3 e=m2*1.25+.002,q=(h-m1)/e;float k=max(abs(q.x),max(abs(q.y),abs(q.z)));if(k>1.)h=m1+(h-m1)/k;float mv=length(v*uRes);float al=mix(.09,.18,clamp(mv*.05,0.,1.));res=mix(h,cc,al);}
 o=vec4(itm(max(rg(res),vec3(0.))),1.);}`;

const MB_F = /* glsl */ `${HEAD}${CAMFN} uniform sampler2D tC,tZ; uniform mat4 uVPu,uPVP; uniform vec3 uCam; uniform vec2 uRes; uniform float uShut,uFrame;
float ign(vec2 p){p+=5.588238*mod(uFrame,64.);return fract(52.9829189*fract(dot(p,vec2(.06711056,.00583715))));}
void main(){float z=textureLod(tZ,vUv,0.).a;vec3 P=uCam+ray(vUv)*z;vec4 a=uVPu*vec4(P,1.),b=uPVP*vec4(P,1.);vec2 v=(a.xy/a.w-b.xy/b.w)*.5*uShut;if(b.w<=0.)v=vec2(0.);
 float l=length(v*uRes);v*=min(1.,uRes.y*.055/max(l,1e-3));l=min(l,uRes.y*.055);vec3 c=textureLod(tC,vUv,0.).rgb;
 if(l>.6){float n=ign(gl_FragCoord.xy)-.5;vec4 s=vec4(c,1.);for(int i=0;i<MB_N;i++){float t=(float(i)+.5+n)/float(MB_N)-.5;vec2 u=vUv+v*t;s+=vec4(textureLod(tC,u,0.).rgb,1.);}c=s.rgb/s.a;}
 o=vec4(c,1.);}`;

const LUM_F = /* glsl */ `${HEAD} uniform sampler2D tC; void main(){vec3 c=vec3(0.);for(int y=0;y<3;y++)for(int x=0;x<3;x++)c+=textureLod(tC,vUv+(vec2(x,y)-1.)*vec2(.006,.011),0.).rgb;float l=dot(c/9.,vec3(.2126,.7152,.0722));vec2 q=(vUv-vec2(.5,.48))*vec2(1.15,1.3);float w=exp(-dot(q,q)*2.2)+.35;o=vec4(log2(max(l,1e-4))*w,w,0.,1.);}`;
const EXP_F = /* glsl */ `${HEAD} uniform sampler2D tC,tP; uniform float uDt,uKey,uReset; void main(){vec2 s=vec2(0.);for(int y=0;y<6;y++)for(int x=0;x<10;x++)s+=textureLod(tC,(vec2(x,y)+.5)/vec2(10.,6.),0.).xy;float l=s.x/s.y;float t=clamp(uKey/exp2(l),.3,6.);float p=textureLod(tP,vec2(.5),0.).r;float k=1.-exp(-uDt*(t<p?2.6:1.4));o=vec4(uReset>.5?t:mix(p,t,k),0.,0.,1.);}`;
const DN_F = /* glsl */ `${HEAD} uniform sampler2D tC; uniform vec2 uPx; uniform float uFirst;
vec3 s(vec2 q){return textureLod(tC,vUv+q*uPx,0.).rgb;}
vec3 k(vec3 a,vec3 b,vec3 c,vec3 d){vec4 w=1./(1.+vec4(max(a.r,max(a.g,a.b)),max(b.r,max(b.g,b.b)),max(c.r,max(c.g,c.b)),max(d.r,max(d.g,d.b))));return (a*w.x+b*w.y+c*w.z+d*w.w)/(w.x+w.y+w.z+w.w);}
void main(){vec3 e=s(vec2(0.)),j=s(vec2(-1.,-1.)),l=s(vec2(1.,-1.)),m=s(vec2(-1.,1.)),n=s(vec2(1.,1.));vec3 a=s(vec2(-2.,-2.)),b=s(vec2(0.,-2.)),c=s(vec2(2.,-2.)),d=s(vec2(-2.,0.)),f=s(vec2(2.,0.)),g=s(vec2(-2.,2.)),h=s(vec2(0.,2.)),i=s(vec2(2.,2.));
 if(uFirst>.5)o=vec4(k(j,l,m,n)*.5+(k(a,b,d,e)+k(b,c,e,f)+k(d,e,g,h)+k(e,f,h,i))*.125,1.);else o=vec4(e*.125+(a+c+g+i)*.03125+(b+d+f+h)*.0625+(j+l+m+n)*.125,1.);}`;
const UP_F = /* glsl */ `${HEAD} uniform sampler2D tC; uniform vec2 uPx; uniform float uGain; void main(){vec3 c=textureLod(tC,vUv,0.).rgb*4.;for(int i=0;i<4;i++){vec2 d=vec2(i==0?1.:(i==1?-1.:0.),i==2?1.:(i==3?-1.:0.));c+=textureLod(tC,vUv+d*uPx,0.).rgb*2.;}for(int i=0;i<4;i++)c+=textureLod(tC,vUv+vec2(i&1,i>>1)*2.*uPx-uPx,0.).rgb;o=vec4(c/16.*uGain,1.);}`;

/* ---------------- Final camera & colour pipeline ---------------- */
const FIN_F = /* glsl */ `${HEAD}
uniform sampler2D tC,tB,tE; uniform vec2 uCan,uRes,uCrop; uniform vec4 uLens,uRs,uGr; uniform vec3 uShT,uHiT; uniform float uTime,uGl,uStat,uFade,uGrain,uSharp;
float h1(vec2 p){vec3 q=fract(vec3(p.xyx)*.1031);q+=dot(q,q.yzx+33.33);return fract((q.x+q.y)*q.z);}
float lum(vec3 c){return dot(c,vec3(.2126,.7152,.0722));}
vec2 lens(vec2 p,float s){float R=length(vec2(uLens.z,1.)),r=length(p*vec2(uLens.z,1.))/R;float t=r*uLens.x;float f=r>1e-3?tan(t)/(r*tan(uLens.x)):uLens.x/tan(uLens.x);return p*mix(1.,f,uLens.y)*(1.-s*r*r);}
vec3 S(vec2 p){return textureLod(tC,p*.5+.5,0.).rgb;}
vec3 agx(vec3 v){
  const mat3 m=mat3(.842479062253094,.0423282422610123,.0423756549057051,.0784335999999992,.878468636469772,.0784336,.0792237451477643,.0791661274605434,.879142973793104);
  v=clamp((log2(max(m*v,1e-10))+12.47393)/16.5,0.,1.);
  vec3 x=v*v,y=x*x; v=15.5*y*x-40.14*y*v+31.96*y-6.868*x*v+.4298*x+.1191*v-.00232;
  float l=dot(v,vec3(.2126,.7152,.0722));
  vec3 pw=pow(max(v,0.),vec3(uGr.y)); float lp=pow(max(l,0.),uGr.y);
  v=mix(vec3(lp),pw,uGr.x);
  const mat3 i=mat3(1.19687900512017,-.0528968517574562,-.0529716355144438,-.0980208811401368,1.15190312990417,-.0980434501171241,-.0990297440797205,-.0989611768448433,1.15107367264116);
  return i*v;
}
void main(){
 vec2 uv=vUv;float gl=uGl;
 if(gl>.001){float ln=floor(uv.y*mix(60.,18.,h1(vec2(floor(uTime*9.),3.))));float q=h1(vec2(ln,floor(uTime*21.)));if(q<gl*.75)uv.x+=(h1(vec2(ln,floor(uTime*27.)+7.))-.5)*gl*.22;vec2 bk=floor(uv*vec2(40.,22.));if(h1(bk+floor(uTime*13.))<gl*.35)uv+=(vec2(h1(bk),h1(bk+9.))-.5)*.09*gl;}
 vec2 p=(uv*2.-1.)*uCrop;
 float v=p.y;p.x+=uRs.x*v+uRs.w*.0009*sin(v*41.+uTime*610.);p.y+=uRs.y*v+uRs.w*.0007*sin(v*57.+uTime*733.);p+=vec2(-p.y/uLens.z,p.x*uLens.z)*uRs.z*v*.7;
 float r2=dot(p*vec2(uLens.z,1.),p*vec2(uLens.z,1.))/(uLens.z*uLens.z+1.);
 float ca=uLens.w;vec2 g0=lens(p,0.);
 vec3 cg=S(g0);
 vec3 c;c.r=cg.r*.4+S(lens(p,-ca)).r*.6;c.g=cg.g;c.b=cg.b*.4+S(lens(p,ca)).b*.6;
 // Very slight glass chromatic softness at extreme corners
 if(r2>.55){float e=(r2-.55)*.0018;c=mix(c,(S(g0+vec2(e,0.))+S(g0-vec2(e,0.)))*.5,.45);}
 // Gentle optical sharpness (not ringing)
 vec2 px=1.4/uRes;
 float n4=dot(S(g0+vec2(px.x,0.))+S(g0-vec2(px.x,0.))+S(g0+vec2(0.,px.y))+S(g0-vec2(0.,px.y)),vec3(.25*.2126,.25*.7152,.25*.0722)),l0=dot(cg,vec3(.2126,.7152,.0722));
 float dt=clamp((l0-n4)*uSharp,-.35*n4,.3*n4+.01);c=max(c+dt,0.);
 float E=textureLod(tE,vec2(.5),0.).r;
 vec3 bl=textureLod(tB,g0*.5+.5,0.).rgb;
 // Subtle halation around very bright sky, not milk over whole image
 float hl=smoothstep(.9,3.,lum(bl));
 c+=bl*hl*.06;
 c*=E;
 c*=1./(1.+r2*r2*.38+r2*.1);
 // Fine, clean sensor noise (5x lower than before)
 vec2 cp=floor(gl_FragCoord.xy);
 float a=h1(cp+fract(uTime*7.13)*917.),b=h1(cp.yx+fract(uTime*5.71)*631.);
 float ns=(a+b-1.);
 float gs=uGrain;
 c+=sqrt(max(c,0.)+.001)*ns*gs*.012;
 c=max(c,0.);
 c=agx(c);
 float l=dot(c,vec3(.2126,.7152,.0722));
 c+=uShT*(1.-smoothstep(0.,.4,l))+uHiT*smoothstep(.4,1.,l);
 c=c*(1.-uGr.z)+uGr.z;
 if(uStat>.001){float s=h1(cp*.5+fract(uTime*9.7)*773.),t=h1(vec2(floor(cp.y*.33),floor(uTime*31.)));vec3 sn=vec3(s*.62+t*.13)*vec3(.92,1.,1.04);sn*=.75+.25*sin(cp.y*1.7);sn+=.28*smoothstep(.96,1.,sin(vUv.y*5.+uTime*3.7));c=mix(c,sn,uStat);}
 c*=1.-uFade;c+=(a-.5)/255.;o=vec4(clamp(c,0.,1.),1.);
}`;

export interface Quality { sh: number; ao: number; shaft: number; ssr: number; mb: number; grass: number; near: number; trees: number; tex: number; scale: number; }
/** PASS 06 rendering features; everything off reproduces the pre-PASS-06 image exactly */
export interface Gfx { gtao: boolean; gtaoQ: number; vol: boolean; volN: number; pcss: boolean; ssr: boolean; ssrN: number; pbr: boolean; }
export type GfxId = "original" | "high" | "ultra" | "cinematic" | "custom";
export const GFX: Record<Exclude<GfxId, "custom">, Gfx> = {
  original: { gtao: false, gtaoQ: 0, vol: false, volN: 0, pcss: false, ssr: false, ssrN: 0, pbr: false },
  high: { gtao: true, gtaoQ: 0, vol: true, volN: 24, pcss: true, ssr: true, ssrN: 20, pbr: true },
  ultra: { gtao: true, gtaoQ: 1, vol: true, volN: 40, pcss: true, ssr: true, ssrN: 28, pbr: true },
  cinematic: { gtao: true, gtaoQ: 2, vol: true, volN: 64, pcss: true, ssr: true, ssrN: 40, pbr: true },
};
export const QUALITY: Record<string, Quality> = {
  low: { sh: 1024, ao: 8, shaft: 10, ssr: 14, mb: 5, grass: 0.45, near: 26, trees: 900, tex: 0.5, scale: 0.62 },
  medium: { sh: 2048, ao: 10, shaft: 16, ssr: 20, mb: 7, grass: 0.8, near: 44, trees: 1250, tex: 1, scale: 0.8 },
  high: { sh: 2048, ao: 14, shaft: 22, ssr: 26, mb: 9, grass: 1.1, near: 58, trees: 1550, tex: 1, scale: 1 },
  ultra: { sh: 2048, ao: 18, shaft: 24, ssr: 32, mb: 12, grass: 1.3, near: 64, trees: 1700, tex: 1, scale: 1.2 },
};

export class Shadows {
  rt: THREE.WebGLRenderTarget;
  cams: THREE.OrthographicCamera[] = [];
  mats = [new THREE.Matrix4(), new THREE.Matrix4(), new THREE.Matrix4()];
  half = [22, 78, 265];
  valid = false;
  constructor(public r: THREE.WebGLRenderer, U: Uniforms, public size: number) {
    // colour attachment keeps a readable copy of the light-space depth (PCSS blocker search); depth texture does the hardware compare
    this.rt = new THREE.WebGLRenderTarget(size * 3, size, { format: THREE.RedFormat, type: THREE.HalfFloatType, minFilter: THREE.NearestFilter, magFilter: THREE.NearestFilter, generateMipmaps: false });
    const d = new THREE.DepthTexture(size * 3, size, THREE.UnsignedIntType);
    d.compareFunction = THREE.LessEqualCompare;
    d.minFilter = d.magFilter = THREE.LinearFilter;
    this.rt.depthTexture = d;
    U.uShadow.value = d;
    U.uSM.value = this.mats;
    if (U.uShTex) U.uShTex.value.set((2 * this.half[0]) / size, (2 * this.half[1]) / size, (2 * this.half[2]) / size);
    for (const h of this.half) this.cams.push(new THREE.OrthographicCamera(-h, h, h, -h, 0, 700));
  }
  rebase(dx: number, dz: number) {
    const t = new THREE.Matrix4().makeTranslation(dx, 0, dz);
    for (const m of this.mats) m.multiply(t);
  }
  update(scene: THREE.Scene, cam: THREE.Vector3, fwd: THREE.Vector3, sun: THREE.Vector3, frame: number) {
    const bias = new THREE.Matrix4().set(0.5, 0, 0, 0.5, 0, 0.5, 0, 0.5, 0, 0, 0.5, 0.5, 0, 0, 0, 1);
    const wasAutoClear = this.r.autoClear, pc = this.r.getClearColor(new THREE.Color()), pa = this.r.getClearAlpha();
    this.r.autoClear = false;
    this.r.setClearColor(0xffffff, 1);
    for (let c = 0; c < 3; c++) {
      if (this.valid && c === 2 && frame % 2) continue;
      const h = this.half[c], o = this.cams[c];
      const dir = new THREE.Vector3(fwd.x, fwd.y * 0.25, fwd.z).normalize();
      const ctr = cam.clone().addScaledVector(dir, h * 0.68);
      ctr.y = Math.max(ctr.y - (c === 0 ? 0 : h * 0.08), 0);
      o.up.set(0, 1, 0);
      o.position.copy(ctr).addScaledVector(sun, 350);
      o.lookAt(ctr);
      o.updateMatrixWorld(true);
      o.matrixWorldInverse.copy(o.matrixWorld).invert();
      // snap in light view space (correct origin-independent texel locking)
      const texel = (2 * h) / this.size;
      const p = ctr.clone().applyMatrix4(o.matrixWorldInverse);
      const dx = (Math.round(p.x / texel) * texel - p.x), dy = (Math.round(p.y / texel) * texel - p.y);
      const ax = new THREE.Vector3().setFromMatrixColumn(o.matrixWorld, 0), ay = new THREE.Vector3().setFromMatrixColumn(o.matrixWorld, 1);
      o.position.addScaledVector(ax, dx).addScaledVector(ay, dy);
      o.updateMatrixWorld(true);
      o.matrixWorldInverse.copy(o.matrixWorld).invert();
      o.updateProjectionMatrix();
      this.mats[c].copy(bias).multiply(o.projectionMatrix).multiply(o.matrixWorldInverse);
      this.rt.viewport.set(c * this.size, 0, this.size, this.size);
      this.rt.scissor.copy(this.rt.viewport);
      this.rt.scissorTest = true;
      this.r.setRenderTarget(this.rt);
      this.r.clear(true, true, false);
      this.r.render(scene, o);
    }
    this.r.setScissorTest(false);
    this.r.setClearColor(pc, pa);
    this.r.autoClear = wasAutoClear;
    this.valid = true;
  }
  dispose() { this.rt.depthTexture?.dispose(); this.rt.dispose(); }
}

const HF = { type: THREE.HalfFloatType, format: THREE.RGBAFormat, depthBuffer: false, generateMipmaps: false } as const;

export class Pipeline {
  scene!: THREE.WebGLRenderTarget; half!: THREE.WebGLRenderTarget; comp!: THREE.WebGLRenderTarget; mb!: THREE.WebGLRenderTarget;
  hist: THREE.WebGLRenderTarget[] = []; lum: THREE.WebGLRenderTarget; exp: THREE.WebGLRenderTarget[] = []; bl: THREE.WebGLRenderTarget[] = [];
  w = 0; h = 0; cw = 0; ch = 0; frame = 0; reset = true;
  VPu = new THREE.Matrix4(); PVP = new THREE.Matrix4(); VPj = new THREE.Matrix4();
  U: Uniforms; own: Uniforms; mesh: THREE.Mesh; fs = new THREE.Scene(); cam = new THREE.Camera();
  m: Record<string, THREE.RawShaderMaterial>;
  q: Quality; water: THREE.Texture; gfx: Gfx = GFX.original;
  constructor(public r: THREE.WebGLRenderer, U: Uniforms, q: Quality, water: THREE.Texture) {
    this.U = U; this.q = q; this.water = water;
    const v = (x: unknown) => ({ value: x });
    this.own = {
      uRx: U.uRx, uUy: U.uUy, uFw: U.uFw, uPj: v(new THREE.Vector4()), uFwd: v(new THREE.Vector3()), uFull: v(new THREE.Vector2()), uHalf: v(new THREE.Vector2()), uRes: v(new THREE.Vector2()), uCan: v(new THREE.Vector2()),
      uVP: v(this.VPj), uVPu: v(this.VPu), uPVP: v(this.PVP), uReset: v(1), uShut: v(0.55), uDt: v(0.016), uKey: v(0.19),
      uFog: v(new THREE.Vector4(0.0042, 30, 0.00062, -2)), uFogSun: v(new THREE.Color()), uFogTint: v(new THREE.Color(1, 1, 1)), uHG: v(0.66),
      uLens: v(new THREE.Vector4(1.1, 0.6, 1.78, 0.002)), uRs: v(new THREE.Vector4()), uGr: v(new THREE.Vector4(1.08, 1.06, 0, 0)), uShT: v(new THREE.Color(0, 0, 0)), uHiT: v(new THREE.Color(0, 0, 0)),
      uGl: v(0), uStat: v(0), uFade: v(0), uGrain: v(1), uSharp: v(0.65), uCrop: v(new THREE.Vector2(1, 1)),
      tG: v(null), tH: v(null), tB0: v(null), tB1: v(null), tB2: v(null),
    };
    const mk = (f: string, u: Uniforms, d: Record<string, number | string> = {}) => new THREE.RawShaderMaterial({ glslVersion: THREE.GLSL3, vertexShader: FSV, fragmentShader: f, uniforms: { ...U, ...this.own, ...u }, depthTest: false, depthWrite: false, defines: d });
    this.m = {
      ...this.lightMats(),
      taa: mk(TAA_F, { tC: v(null), tH: v(null) }),
      mb: mk(MB_F, { tC: v(null), tZ: v(null) }, { MB_N: q.mb }),
      lum: mk(LUM_F, { tC: v(null) }),
      exp: mk(EXP_F, { tC: v(null), tP: v(null) }),
      dn: mk(DN_F, { tC: v(null), uPx: v(new THREE.Vector2()), uFirst: v(0) }),
      up: mk(UP_F, { tC: v(null), uPx: v(new THREE.Vector2()), uGain: v(1) }),
      fin: mk(FIN_F, { tC: v(null), tB: v(null), tE: v(null) }),
    };
    this.m.up.blending = THREE.CustomBlending;
    this.m.up.blendEquation = THREE.AddEquation;
    this.m.up.blendSrc = THREE.OneFactor;
    this.m.up.blendDst = THREE.OneFactor;
    this.m.up.transparent = true;
    const geo = new THREE.BufferGeometry();
    geo.setAttribute("position", new THREE.BufferAttribute(new Float32Array([-1, -1, 0, 3, -1, 0, -1, 3, 0]), 3));
    this.mesh = new THREE.Mesh(geo, this.m.fin);
    this.mesh.frustumCulled = false;
    this.fs.add(this.mesh);
    this.lum = new THREE.WebGLRenderTarget(64, 36, { ...HF, minFilter: THREE.LinearFilter, magFilter: THREE.LinearFilter });
    for (let i = 0; i < 2; i++) this.exp.push(new THREE.WebGLRenderTarget(1, 1, { ...HF, minFilter: THREE.NearestFilter, magFilter: THREE.NearestFilter }));
  }
  /** AO / volumetric / composition materials depend on the Gfx feature set (compile-time defines) */
  private lightMats() {
    const v = (x: unknown) => ({ value: x }), q = this.q, g = this.gfx;
    const mk = (f: string, u: Uniforms, d: Record<string, number | string>) => new THREE.RawShaderMaterial({ glslVersion: THREE.GLSL3, vertexShader: FSV, fragmentShader: f, uniforms: { ...this.U, ...this.own, ...u }, depthTest: false, depthWrite: false, defines: d });
    const sg = Math.pow(620, 1 / q.ssr).toFixed(4), sg2 = Math.pow(260, 1 / Math.max(1, g.ssrN)).toFixed(4);
    const on = (k: boolean, d: Record<string, number | string>) => (k ? d : {});
    const gq = [[2, 4, 1.4], [3, 6, 1.7], [4, 8, 2.0]][g.gtaoQ] || [2, 4, 1.4];
    const gb = g.gtao || g.ssr || g.pbr;
    return {
      ao: mk(AO_F, { tD: v(null) }, { AO_N: q.ao, SH_N: g.vol ? g.volN : q.shaft, ...on(g.gtao, { GTAO: 1, GT_D: gq[0], GT_S: gq[1], GT_R: gq[2].toFixed(2) }), ...on(g.vol, { VOL2: 1 }) }),
      comp: mk(COMP_F, { tC: v(null), tD: v(null), tA: v(null), tW: v(this.water) }, { SSR_N: q.ssr, SSR_G: sg, ...on(gb, { GBUF: 1 }), ...on(g.gtao, { GTAO: 1 }), ...on(g.vol, { VOL2: 1 }), ...on(g.ssr, { SSR2: 1, SSR_N2: g.ssrN, SSR_G2: sg2 }) }),
    };
  }
  setGfx(g: Gfx) {
    this.gfx = g;
    this.m.ao?.dispose(); this.m.comp?.dispose();
    Object.assign(this.m, this.lightMats());
    this.reset = true;
  }
  setSize(cw: number, ch: number, scale: number) {
    const w = Math.max(320, Math.round((cw * scale) / 2) * 2), h = Math.max(180, Math.round((ch * scale) / 2) * 2);
    this.own.uCan.value.set(cw, ch);
    this.own.uLens.value.z = cw / ch;
    if (this.cw !== cw || this.ch !== ch) { this.r.setPixelRatio(1); this.r.setSize(cw, ch, false); this.cw = cw; this.ch = ch; }
    if (w === this.w && h === this.h) return;
    this.w = w; this.h = h; this.reset = true;
    [this.scene, this.half, this.comp, this.mb, ...this.hist, ...this.bl].forEach((t) => { t?.depthTexture?.dispose(); t?.dispose(); });
    const L = { minFilter: THREE.LinearFilter, magFilter: THREE.LinearFilter }, N = { minFilter: THREE.NearestFilter, magFilter: THREE.NearestFilter };
    // colour + thin G-buffer (normal, roughness, indirect fraction, reflection weight) in one MRT pass
    this.scene = new THREE.WebGLRenderTarget(w, h, { ...HF, ...L, depthBuffer: true, count: 2 });
    const d = new THREE.DepthTexture(w, h, THREE.UnsignedIntType);
    d.minFilter = d.magFilter = THREE.NearestFilter;
    this.scene.depthTexture = d;
    this.half = new THREE.WebGLRenderTarget(w >> 1, h >> 1, { ...HF, ...N });
    this.comp = new THREE.WebGLRenderTarget(w, h, { ...HF, ...L });
    this.mb = new THREE.WebGLRenderTarget(w, h, { ...HF, ...L });
    this.hist = [0, 1].map(() => new THREE.WebGLRenderTarget(w, h, { ...HF, ...L }));
    this.bl = [];
    let bw = w >> 1, bh = h >> 1;
    for (let i = 0; i < 6; i++) { this.bl.push(new THREE.WebGLRenderTarget(Math.max(2, bw), Math.max(2, bh), { ...HF, ...L })); bw >>= 1; bh >>= 1; }
    this.own.uFull.value.set(w, h);
    this.own.uRes.value.set(w, h);
    this.own.uHalf.value.set(w >> 1, h >> 1);
  }
  pass(m: THREE.RawShaderMaterial, t: THREE.WebGLRenderTarget | null, u: Record<string, unknown> = {}) {
    for (const k in u) m.uniforms[k].value = u[k];
    this.mesh.material = m;
    m.uniformsNeedUpdate = true;
    this.r.setRenderTarget(t);
    this.r.render(this.fs, this.cam);
  }
  rebase(dx: number, dz: number) { this.PVP.multiply(new THREE.Matrix4().makeTranslation(dx, 0, dz)); }
  begin(c: THREE.PerspectiveCamera) {
    const f = this.frame, hal = (i: number, b: number) => { let r = 0, k = 1; while (i > 0) { k /= b; r += k * (i % b); i = Math.floor(i / b); } return r; };
    c.updateMatrixWorld(true);
    c.matrixWorldInverse.copy(c.matrixWorld).invert();
    c.updateProjectionMatrix();
    this.VPu.multiplyMatrices(c.projectionMatrix, c.matrixWorldInverse);
    if (this.reset) this.PVP.copy(this.VPu);
    const i = (f % 16) + 1, jx = ((hal(i, 2) - 0.5) * 2) / this.w, jy = ((hal(i, 3) - 0.5) * 2) / this.h, P = c.projectionMatrix.elements;
    P[8] += jx; P[9] += jy;
    c.projectionMatrixInverse.copy(c.projectionMatrix).invert();
    this.VPj.multiplyMatrices(c.projectionMatrix, c.matrixWorldInverse);
    const X = new THREE.Vector3(), Y = new THREE.Vector3(), Z = new THREE.Vector3();
    c.matrixWorld.extractBasis(X, Y, Z);
    Z.negate();
    this.own.uFwd.value.copy(Z);
    this.U.uFw.value.copy(Z).addScaledVector(X, P[8] / P[0]).addScaledVector(Y, P[9] / P[5]);
    this.U.uRx.value.copy(X).multiplyScalar(1 / P[0]);
    this.U.uUy.value.copy(Y).multiplyScalar(1 / P[5]);
    this.own.uPj.value.set(P[0], P[5], c.near, c.far);
    this.U.uCam.value.setFromMatrixPosition(c.matrixWorld);
    this.U.uFrame.value = f;
  }
  end(dt: number, toScreen = true) {
    const m = this.m, f = this.frame, A = this.hist[f & 1], B = this.hist[(f + 1) & 1];
    this.own.uReset.value = this.reset ? 1 : 0;
    this.own.uDt.value = dt;
    this.own.tG.value = this.scene.textures[1]; this.own.tH.value = B.texture;
    this.own.tB0.value = this.bl[0].texture; this.own.tB1.value = this.bl[1].texture; this.own.tB2.value = this.bl[2].texture;
    this.pass(m.ao, this.half, { tD: this.scene.depthTexture });
    this.pass(m.comp, this.comp, { tC: this.scene.textures[0], tD: this.scene.depthTexture, tA: this.half.texture });
    this.pass(m.taa, A, { tC: this.comp.texture, tH: B.texture });
    this.pass(m.mb, this.mb, { tC: A.texture, tZ: this.comp.texture });
    this.pass(m.lum, this.lum, { tC: A.texture });
    const eA = this.exp[f & 1], eB = this.exp[(f + 1) & 1];
    this.pass(m.exp, eA, { tC: this.lum.texture, tP: eB.texture });
    let src: THREE.Texture = this.mb.texture, sw = this.w, sh = this.h;
    this.bl.forEach((t, i) => { m.dn.uniforms.uPx.value.set(1 / sw, 1 / sh); this.pass(m.dn, t, { tC: src, uFirst: i === 0 ? 1 : 0 }); src = t.texture; sw = t.width; sh = t.height; });
    this.r.autoClear = false;
    for (let i = this.bl.length - 1; i > 0; i--) { const s = this.bl[i]; m.up.uniforms.uPx.value.set(1 / s.width, 1 / sh); m.up.uniforms.uPx.value.set(1 / s.width, 1 / s.height); this.pass(m.up, this.bl[i - 1], { tC: s.texture, uGain: 1 }); }
    m.fin.uniforms.tB.value = this.bl[0].texture;
    if (toScreen) this.pass(m.fin, null, { tC: this.mb.texture, tE: eA.texture });
    this.PVP.copy(this.VPu);
    this.reset = false;
    this.frame++;
  }
}
