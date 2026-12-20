#ifndef CUSTOM_HELPER_INCLUDED
#define CUSTOM_HELPER_INCLUDED

float3 ComputeRimLight(float3 normalWS, float3 viewDirWS, float power)
{
    float ndotv = saturate(dot(normalWS, viewDirWS));
    return pow(1.0 - ndotv, power);
}

#endif
