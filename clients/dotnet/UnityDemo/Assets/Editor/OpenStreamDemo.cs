using UnityEditor;
using UnityEditor.SceneManagement;
using UnityEngine;
using PatchPackDemo;

internal static class OpenStreamDemo
{
    [MenuItem("PatchPack/Open Stream Demo")]
    private static void Open()
    {
        if (!EditorSceneManager.SaveCurrentModifiedScenesIfUserWantsTo()) return;
        var scene = EditorSceneManager.NewScene(NewSceneSetup.DefaultGameObjects, NewSceneMode.Single);
        var camera = Camera.main;
        camera.transform.position = new Vector3(0f, 15f, -10f);
        camera.transform.rotation = Quaternion.LookRotation(Vector3.zero - camera.transform.position);
        camera.orthographic = true;
        camera.orthographicSize = 8f;

        var field = GameObject.CreatePrimitive(PrimitiveType.Plane);
        field.name = "Field";
        field.transform.localScale = new Vector3(1.6f, 1f, 1f);
        new GameObject("PatchPack stream").AddComponent<PatchPackStreamDemo>();
        EditorSceneManager.MarkSceneDirty(scene);
    }
}
