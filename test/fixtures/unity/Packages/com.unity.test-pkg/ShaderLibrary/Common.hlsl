#ifndef TEST_PKG_COMMON_INCLUDED
#define TEST_PKG_COMMON_INCLUDED

#define UNITY_TEST_PI 3.1415926

struct CommonSurfaceData
{
    float3 albedo;
    float roughness;
};

float3 ApplyToneSimple(float3 color, float exposure)
{
    return saturate(color * exposure);
}

#endif
